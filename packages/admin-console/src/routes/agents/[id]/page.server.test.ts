import { beforeEach, describe, expect, it, mock } from "bun:test"
import { isHttpError, isRedirect } from "@sveltejs/kit"
import type { SQL } from "drizzle-orm"
import {
  FOREIGN_TENANT_ID,
  HOME_TENANT_ID,
  adminPrincipal,
  createAccessSimulator,
  principal,
  projectRows,
  routeEvent,
  rowMatches,
} from "#lib/server/route-access.test-fixture.ts"
import { REQUIRED_ENGINE_CONTRACT, SUPPORTED_ENGINE_CONTRACT } from "#lib/server/agent-update-status.ts"

const OUTDATED_AGENT_ID = "a3000000-0000-4000-8000-000000000001"
const CURRENT_AGENT_ID = "a3000000-0000-4000-8000-000000000002"
const UNREPORTED_AGENT_ID = "a3000000-0000-4000-8000-000000000003"
const INTEGRATION_AGENT_ID = "a3000000-0000-4000-8000-000000000004"
const FOREIGN_AGENT_ID = "a9000000-0000-4000-8000-000000000031"
const SIGNALLED_AGENT_ID = "a3000000-0000-4000-8000-000000000005"
const NEWER_AGENT_ID = "a3000000-0000-4000-8000-000000000006"
const OLDER_AGENT_ID = "a3000000-0000-4000-8000-000000000007"
const MEMBER_ID = "b2000000-0000-4000-8000-000000000002"
const C = REQUIRED_ENGINE_CONTRACT

const access = createAccessSimulator()
const tenantScopes: string[] = []

const row = (fields: Record<string, unknown>): Record<string, unknown> => ({
  userId: "b2000000-0000-4000-8000-000000000002",
  userEmail: "member@corp.example",
  userDisplayName: "Member",
  machineUpn: null,
  agentVersion: "1.1.0",
  engineVersion: "1.1.0",
  configStatus: null,
  configContract: null,
  sessionCount: 2,
  uptimeSeconds: 120,
  upnMismatch: false,
  lastHeartbeatAt: new Date(),
  revokedAt: null,
  createdAt: new Date("2026-12-01T00:00:00Z"),
  ...fields,
})

const agentRows: Record<string, unknown>[] = [
  row({
    id: OUTDATED_AGENT_ID,
    tenantId: HOME_TENANT_ID,
    hostname: "outdated",
    agentType: "desktop",
    agentVersion: "1.0.0",
    engineVersion: "1.0.0",
    configStatus: "engine_update_required",
    configContract: C,
  }),
  row({ id: CURRENT_AGENT_ID, tenantId: HOME_TENANT_ID, hostname: "current", agentType: "tui", configContract: C }),
  row({ id: SIGNALLED_AGENT_ID, tenantId: HOME_TENANT_ID, hostname: "signalled", agentType: "desktop", configContract: C }),
  row({ id: NEWER_AGENT_ID, tenantId: HOME_TENANT_ID, hostname: "newer", agentType: "tui", engineVersion: "1.2.0", configContract: C }),
  row({ id: OLDER_AGENT_ID, tenantId: HOME_TENANT_ID, hostname: "older", agentType: "tui", engineVersion: "1.0.0", configContract: C }),
  row({
    id: UNREPORTED_AGENT_ID,
    tenantId: HOME_TENANT_ID,
    hostname: "unreported",
    agentType: "vscode",
    agentVersion: "legacy",
    engineVersion: null,
  }),
  row({ id: INTEGRATION_AGENT_ID, tenantId: HOME_TENANT_ID, hostname: "integration", agentType: "integration" }),
  row({
    id: FOREIGN_AGENT_ID,
    tenantId: FOREIGN_TENANT_ID,
    hostname: "foreign",
    agentType: "desktop",
    configStatus: "config_format_unsupported",
  }),
]

import * as __actualAuth from "#lib/server/auth.ts"
mock.module("#lib/server/auth.ts", () => ({
  ...__actualAuth,
  requireAuth: access.requireAuth,
  requireRole: access.requireRole,
}))

import * as __actualDepartmentAuth from "#lib/server/department-auth.ts"
mock.module("#lib/server/department-auth.ts", () => ({
  ...__actualDepartmentAuth,
  requireAnyPermission: access.requireAnyPermission,
}))

mock.module("#lib/server/audit.ts", () => ({ auditLog: async () => undefined }))

const signalScopes: string[] = []
import * as __actualSignals from "#lib/server/client-compatibility-signals.ts"
mock.module("#lib/server/client-compatibility-signals.ts", () => ({
  ...__actualSignals,
  recentCompatibilitySignals: async (tenantId: string) => {
    signalScopes.push(tenantId)
    return tenantId === HOME_TENANT_ID
      ? [
          {
            source: "audit_batch",
            userId: MEMBER_ID,
            agentType: "desktop",
            clientVersion: "1.1.0",
            reason: "audit_content_unknown",
            seenCount: 2,
            firstSeenAt: "2026-12-09T00:00:00.000Z",
            lastSeenAt: "2026-12-09T01:00:00.000Z",
          },
        ]
      : []
  },
}))
process.env.ADMIN_CONSOLE_VERSION = "1.1.0"

const fakeDb = () => ({
  select: (projection?: Record<string, unknown>) => {
    const fromChain = {
      leftJoin: () => fromChain,
      where: (condition: SQL) => ({
        limit: () =>
          Promise.resolve(
            projectRows(
              agentRows.filter((candidate) => rowMatches(candidate, condition)),
              projection,
            ),
          ),
      }),
    }
    return { from: () => fromChain }
  },
})

mock.module("#db", () => ({
  db: fakeDb,
  withTenantDbTransaction: async (tenantId: string, callback: (tx: ReturnType<typeof fakeDb>) => Promise<unknown>) => {
    tenantScopes.push(tenantId)
    return callback(fakeDb())
  },
}))

const { load } = await import("./+page.server")

type Loaded = {
  agent: {
    id: string
    hostname: string
    agentType: string
    agentVersion: string
    engineVersion: string | null
    configStatus: string | null
    configContract: number | null
    requiredContract: number
    supportedContract: number
    consoleVersion: string
    consoleSignals: Array<{ reason: string; lastSeenAt: string }>
    updateStatus: string | null
    heartbeatStatus: string
  }
}

const pageEvent = (id: string) => routeEvent(`http://localhost/agents/${id}`, {}, { id })

async function loaded(id: string): Promise<Loaded> {
  return (await load(pageEvent(id))) as Loaded
}

async function thrownBy(id: string): Promise<unknown> {
  try {
    await load(pageEvent(id))
  } catch (thrown) {
    return thrown
  }
  return undefined
}

describe("/agents/[id] page load", () => {
  beforeEach(() => {
    tenantScopes.length = 0
    signalScopes.length = 0
    access.signIn(principal({ flags: { view_fleet: true } }))
  })

  it("sends a signed-out visitor to sign-in", async () => {
    access.signOut()
    const thrown = await thrownBy(OUTDATED_AGENT_ID)
    expect(isRedirect(thrown)).toBe(true)
    expect(tenantScopes).toEqual([])
  })

  it("refuses a member without a fleet permission with a generic 403", async () => {
    access.signIn(principal({ flags: { use_agent: true } }))
    const thrown = await thrownBy(OUTDATED_AGENT_ID)
    expect(isHttpError(thrown) && thrown.status === 403).toBe(true)
    expect(tenantScopes).toEqual([])
  })

  it.each([{ view_fleet: true }, { view_all_usage: true }, { manage_devices: true }])(
    "lets %p read the device detail",
    async (flags) => {
      access.signIn(principal({ flags }))
      expect((await loaded(CURRENT_AGENT_ID)).agent.id).toBe(CURRENT_AGENT_ID)
    },
  )

  it("answers 404 for another tenant's device and scopes the query to the caller's tenant", async () => {
    const thrown = await thrownBy(FOREIGN_AGENT_ID)
    expect(isHttpError(thrown) && thrown.status === 404).toBe(true)
    expect(tenantScopes).toEqual([HOME_TENANT_ID])
  })

  it.each(["1 or 1=1", "not-a-uuid", "../users"])("answers 404 for the malformed id %p without a query", async (id) => {
    const thrown = await thrownBy(id)
    expect(isHttpError(thrown) && thrown.status === 404).toBe(true)
    expect(tenantScopes).toEqual([])
  })

  it("shows app, versions and Update required for an outdated client", async () => {
    const { agent } = await loaded(OUTDATED_AGENT_ID)
    expect(agent).toMatchObject({
      hostname: "outdated",
      agentType: "desktop",
      agentVersion: "1.0.0",
      engineVersion: "1.0.0",
      configStatus: "engine_update_required",
      configContract: C,
      requiredContract: C,
      supportedContract: SUPPORTED_ENGINE_CONTRACT,
      consoleVersion: "1.1.0",
      consoleSignals: [],
      updateStatus: "update_required",
      heartbeatStatus: "online",
    })
  })

  it("shows Up to date and Unknown from the same helper", async () => {
    expect((await loaded(CURRENT_AGENT_ID)).agent.updateStatus).toBe("up_to_date")
    expect((await loaded(UNREPORTED_AGENT_ID)).agent).toMatchObject({ updateStatus: "unknown", configContract: null })
  })

  it("shows Update available and Console update required against the console's version", async () => {
    expect((await loaded(OLDER_AGENT_ID)).agent.updateStatus).toBe("update_available")
    expect((await loaded(NEWER_AGENT_ID)).agent.updateStatus).toBe("console_update_required")
  })

  it("shows the console-update signal recorded for this user, app and version, from the caller's tenant only", async () => {
    const { agent } = await loaded(SIGNALLED_AGENT_ID)
    expect(agent.updateStatus).toBe("console_update_required")
    expect(agent.consoleSignals).toEqual([{ reason: "audit_content_unknown", lastSeenAt: "2026-12-09T01:00:00.000Z" }])
    expect(signalScopes).toEqual([HOME_TENANT_ID])
  })

  it("does not rate an integration registration", async () => {
    expect((await loaded(INTEGRATION_AGENT_ID)).agent.updateStatus).toBeNull()
  })

  it("returns no secrets or credential fields", async () => {
    access.signIn(adminPrincipal())
    const { agent } = await loaded(OUTDATED_AGENT_ID)
    expect(Object.keys(agent)).not.toContain("deviceSecretHash")
    expect(Object.keys(agent)).not.toContain("deviceId")
    expect(Object.keys(agent)).not.toContain("clientId")
  })
})
