import { afterAll, beforeAll, describe, expect, it, mock, setDefaultTimeout } from "bun:test"
import type { AuthContext } from "#lib/server/auth.ts"
import { testAuditSigningKeyEnc } from "#lib/server/audit-signing-keys.test-support.ts"
import { DeviceHeartbeat } from "@vindcom/platform-core/device-api/heartbeat"
import { DATABASE_FIXTURE_TIMEOUT_MS } from "../../../../../lib/server/pg-test-timeouts.test-fixture"
import { sql, eq } from "drizzle-orm"

const TEST_TENANT_ID = "77777777-8888-4999-8aaa-cccccccccccc"

async function heartbeatData(response: Response): Promise<DeviceHeartbeat.Response> {
  return DeviceHeartbeat.ResponseBody.parse(await response.json()).data
}

function isDedicatedTestDatabase(): boolean {
  try {
    const name = new URL(process.env.DATABASE_URL ?? "").pathname.replace(/^\//, "")
    return /test/i.test(name)
  } catch {
    return false
  }
}

async function databaseReachable(): Promise<boolean> {
  try {
    const { db } = await import("#db")
    await db().execute(sql`SELECT 1`)
    return true
  } catch {
    return false
  }
}

const available = isDedicatedTestDatabase() && (await databaseReachable())

if (!available) {
  console.warn(
    "[agent-heartbeat.integration] skipped — only runs against a dedicated database whose name contains 'test' (set DATABASE_URL accordingly)",
  )
}

const SANDBOX_USER_UUID = "88888888-9999-4aaa-8bbb-dddddddddddd"
const SANDBOX_IDP_USER_ID = "local:heartbeat-test@ellmgate.invalid"

function consoleCaller(tenantId: string, userId: string, email: string): AuthContext {
  return { tenantId, userId, subjectSpace: "console", email, roles: [], session: null }
}

let mockAuth: AuthContext = consoleCaller(TEST_TENANT_ID, SANDBOX_USER_UUID, "heartbeat-test@ellmgate.invalid")

mock.module("#lib/server/auth.ts", () => ({
  requireAuth: async () => mockAuth,
}))

import * as __actualAudit from "#lib/server/audit.ts"

setDefaultTimeout(DATABASE_FIXTURE_TIMEOUT_MS)
mock.module("#lib/server/audit.ts", () => ({ ...__actualAudit, auditLog: async () => undefined }))

describe.skipIf(!available)("POST /api/v1/device/heartbeats (integration — real Postgres)", () => {
  beforeAll(async () => {
    const { db } = await import("#db")
    const { tenantTable, userTable } = await import("#schema")
    await db().delete(tenantTable).where(eq(tenantTable.id, TEST_TENANT_ID))
    await db()
      .insert(tenantTable)
      .values({
        id: TEST_TENANT_ID,
        name: "Agent Heartbeat Integration Test Tenant",
        slug: `agent-heartbeat-integration-test-${TEST_TENANT_ID}`,
        entraDirectoryId: TEST_TENANT_ID,
        idpDirectoryId: TEST_TENANT_ID,
        auditSigningKeyEnc: await testAuditSigningKeyEnc(),
      })
    await db().insert(userTable).values({
      id: SANDBOX_USER_UUID,
      tenantId: TEST_TENANT_ID,
      entraObjectId: SANDBOX_IDP_USER_ID,
      idpUserId: SANDBOX_IDP_USER_ID,
      email: "heartbeat-test@ellmgate.invalid",
      displayName: "Heartbeat Test",
      authSource: "local",
      enabled: true,
    })
  })

  afterAll(async () => {
    const { db } = await import("#db")
    const { tenantTable } = await import("#schema")
    await db().delete(tenantTable).where(eq(tenantTable.id, TEST_TENANT_ID))
  })

  it("resolves a local/community bearer whose token subject is the raw user.id, not entraObjectId", async () => {
    const { POST } = await import("./+server")
    const request = new Request("http://localhost/api/v1/device/heartbeats", {
      method: "POST",
      headers: { Authorization: "Bearer irrelevant-mocked-auth", "Content-Type": "application/json" },
      body: JSON.stringify({
        hostname: "heartbeat-test-host",
        agentVersion: "1.0.0",
        agentType: "desktop",
        sessionCount: 0,
        uptimeSeconds: 0,
      }),
    })
    const response = await POST({ request } as never)
    expect(response.status).toBe(200)
    const body = await heartbeatData(response)
    expect(body).toHaveProperty("blocked")
  })

  it("keeps a revoked device blocked across concurrent and repeated heartbeats until it is restored", async () => {
    const { POST } = await import("./+server")
    const { db } = await import("#db")
    const { agentRegistrationTable } = await import("#schema")
    const send = async () => {
      const request = new Request("http://localhost/api/v1/device/heartbeats", {
        method: "POST",
        headers: { Authorization: "Bearer irrelevant-mocked-auth", "Content-Type": "application/json" },
        body: JSON.stringify({
          hostname: "revoke-race-host",
          agentVersion: "1.0.0",
          agentType: "tui",
          sessionCount: 0,
          uptimeSeconds: 0,
        }),
      })
      return POST({ request } as never)
    }

    const first = await Promise.all([send(), send(), send()])
    expect(first.map((response) => response.status)).toEqual([200, 200, 200])
    const registrations = await db()
      .select({ id: agentRegistrationTable.id })
      .from(agentRegistrationTable)
      .where(eq(agentRegistrationTable.hostname, "revoke-race-host"))
    expect(registrations.length).toBe(1)

    await db()
      .update(agentRegistrationTable)
      .set({ revokedAt: new Date() })
      .where(eq(agentRegistrationTable.hostname, "revoke-race-host"))
    const blocked = await heartbeatData(await send())
    expect(blocked.blocked).toBe(true)
    expect(blocked.blockedReason).toBe("registration_revoked")

    await db()
      .update(agentRegistrationTable)
      .set({ revokedAt: null })
      .where(eq(agentRegistrationTable.hostname, "revoke-race-host"))
    const restored = await heartbeatData(await send())
    expect(restored.blockedReason).not.toBe("registration_revoked")
  })
})
