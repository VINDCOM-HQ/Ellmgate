import { afterAll, beforeAll, describe, expect, mock, setDefaultTimeout, test } from "bun:test"
import { testAuditSigningKeyEnc } from "#lib/server/audit-signing-keys.test-support.ts"
import { eq, sql } from "drizzle-orm"
import { DATABASE_FIXTURE_TIMEOUT_MS } from "./pg-test-timeouts.test-fixture"

const TENANT_ID = "44444444-5555-4666-8777-888888888888"
const IDP = "https://idp.session-assurance.example.com"

function isDedicatedTestDatabase(): boolean {
  try {
    return /test/i.test(new URL(process.env.DATABASE_URL ?? "").pathname.replace(/^\//, ""))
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
setDefaultTimeout(DATABASE_FIXTURE_TIMEOUT_MS)

mock.module("#lib/server/audit.ts", () => ({
  auditLogSessionAssuranceChange: async () => {},
  auditLogSessionAssurancePending: async () => {},
}))

const { AgentSessionAssurance } = await import("./agent-session-assurance")

function observation(subject: string) {
  return { subject, interactive: true, nowMs: Date.now() }
}

describe.skipIf(!available)("agent session assurance under concurrent writers (real Postgres)", () => {
  beforeAll(async () => {
    const { db } = await import("#db")
    const { tenantTable } = await import("#schema")
    await db().delete(tenantTable).where(eq(tenantTable.id, TENANT_ID))
    await db()
      .insert(tenantTable)
      .values({
        id: TENANT_ID,
        name: "Session Assurance Concurrency Test Tenant",
        slug: `session-assurance-concurrency-${TENANT_ID}`,
        entraDirectoryId: TENANT_ID,
        idpDirectoryId: TENANT_ID,
        agentSessionAssuranceIssuers: { [IDP]: { level: "idp_auth_time", pending: null, observedAt: Date.now() } },
        auditSigningKeyEnc: await testAuditSigningKeyEnc(),
      })
  })

  afterAll(async () => {
    const { db } = await import("#db")
    const { tenantTable } = await import("#schema")
    await db().delete(tenantTable).where(eq(tenantTable.id, TENANT_ID))
  })

  test("a strict pin set while bootstraps record observations is never undone and no observation is lost", async () => {
    const subjects = Array.from({ length: 12 }, (_, index) => `subject-${index}`)
    await Promise.all([
      AgentSessionAssurance.setPinned(TENANT_ID, IDP, true, false),
      ...subjects.map((subject) =>
        AgentSessionAssurance.recordObservation(TENANT_ID, IDP, "engine_tracked", observation(subject)),
      ),
    ])
    const status = await AgentSessionAssurance.status(TENANT_ID, IDP)
    expect(status.pinned).toBe(true)
    expect(status.level).toBe("idp_auth_time")
    expect(status.pendingDowngrade?.observations).toBe(12)
  })

  test("an administrator's confirmation racing with bootstraps is not reverted", async () => {
    await AgentSessionAssurance.setPinned(TENANT_ID, IDP, false, false)
    const results = await Promise.all([
      AgentSessionAssurance.confirmDowngrade(TENANT_ID, IDP),
      ...Array.from({ length: 12 }, (_, index) =>
        AgentSessionAssurance.recordObservation(TENANT_ID, IDP, "engine_tracked", observation(`late-${index}`)),
      ),
    ])
    expect(results[0]).toMatchObject({ from: "idp_auth_time", to: "engine_tracked", cause: "administrator" })
    const status = await AgentSessionAssurance.status(TENANT_ID, IDP)
    expect(status.level).toBe("engine_tracked")
    expect(status.pendingDowngrade).toBeNull()
    expect(await AgentSessionAssurance.readForAgents(TENANT_ID, IDP, IDP)).toBe("engine_tracked")
  })

  test("a local issuer sign-in recorded before the identity provider never locks its agents out", async () => {
    const { db } = await import("#db")
    const { tenantTable } = await import("#schema")
    await db()
      .update(tenantTable)
      .set({
        agentSessionAssuranceIssuers: { local: { level: "idp_auth_time", pending: null, observedAt: Date.now() } },
        agentSessionAssurancePinned: false,
        agentSessionAssurancePinnedIssuer: null,
      })
      .where(eq(tenantTable.id, TENANT_ID))
    expect(await AgentSessionAssurance.status(TENANT_ID, IDP)).toMatchObject({ level: "unknown", observed: false })
    await AgentSessionAssurance.recordObservation(TENANT_ID, IDP, "engine_tracked", {
      subject: "first",
      interactive: true,
      nowMs: Date.now(),
    })
    expect(await AgentSessionAssurance.readForAgents(TENANT_ID, IDP, IDP)).toBe("engine_tracked")
    expect(await AgentSessionAssurance.setPinned(TENANT_ID, IDP, true, true)).toBe("not_idp_auth_time")
  })
})
