import { afterAll, beforeEach, describe, expect, it, mock } from "bun:test"
import { getTableName, type SQL, type Table } from "drizzle-orm"
import { ConsoleContract } from "@vindcom/platform-core/device-api/console-contract"
import {
  FOREIGN_TENANT_ID,
  HOME_TENANT_ID,
  createAccessSimulator,
  principal,
  projectRows,
  routeEvent,
  rowMatches,
} from "#lib/server/route-access.test-fixture.ts"
import { REQUIRED_ENGINE_CONTRACT } from "#lib/server/agent-update-status.ts"
import { auditDeviceKey } from "#lib/server/client-compatibility-signals.ts"

const HOME_USER = "b2000000-0000-4000-8000-000000000002"
const FOREIGN_USER = "b9000000-0000-4000-8000-000000000009"
const NOW = new Date()
const RECENT = new Date(NOW.getTime() - 60_000)
const C = REQUIRED_ENGINE_CONTRACT

const access = createAccessSimulator()
const tenantScopes: string[] = []

const registration = (fields: Record<string, unknown>) => ({
  userId: HOME_USER,
  agentVersion: "1.1.0",
  engineVersion: "1.1.0",
  configStatus: null,
  configContract: C,
  ...fields,
})

const tables: Record<string, Record<string, unknown>[]> = {
  agent_registration: [
    registration({ tenantId: HOME_TENANT_ID, agentType: "tui" }),
    registration({ tenantId: HOME_TENANT_ID, agentType: "desktop", configStatus: "engine_update_required" }),
    registration({ tenantId: HOME_TENANT_ID, agentType: "vscode", engineVersion: "1.0.0" }),
    registration({ tenantId: HOME_TENANT_ID, agentType: "tui", engineVersion: "1.3.0" }),
    registration({ tenantId: HOME_TENANT_ID, agentType: "desktop", engineVersion: "1.1.0", userId: "b2000000-0000-4000-8000-000000000003" }),
    registration({ tenantId: HOME_TENANT_ID, agentType: "integration", agentVersion: "gateway", engineVersion: null, configContract: null }),
    registration({ tenantId: FOREIGN_TENANT_ID, userId: FOREIGN_USER, agentType: "tui", engineVersion: "9.0.0" }),
    registration({ tenantId: FOREIGN_TENANT_ID, userId: FOREIGN_USER, agentType: "tui", configStatus: "engine_update_required" }),
  ],
  client_compatibility_signal: [
    {
      tenantId: HOME_TENANT_ID,
      source: "audit_batch",
      deviceKey: auditDeviceKey("b2000000-0000-4000-8000-000000000003", "device-1"),
      userId: "b2000000-0000-4000-8000-000000000003",
      agentType: "desktop",
      clientVersion: "1.1.0",
      reason: "audit_content_unknown",
      seenCount: 3,
      firstSeenAt: RECENT,
      lastSeenAt: RECENT,
    },
    {
      tenantId: FOREIGN_TENANT_ID,
      source: "config_request",
      deviceKey: "cfg-foreign",
      userId: FOREIGN_USER,
      agentType: "tui",
      clientVersion: "9.0.0",
      reason: "config_contract_newer",
      seenCount: 1,
      firstSeenAt: RECENT,
      lastSeenAt: RECENT,
    },
  ],
  gateway_device_heartbeat: [
    { tenantId: HOME_TENANT_ID, instanceId: "gw-old", gatewayVersion: "1.0.0", lastSeenAt: RECENT },
    { tenantId: HOME_TENANT_ID, instanceId: "gw-new", gatewayVersion: "1.2.0", lastSeenAt: RECENT },
    { tenantId: HOME_TENANT_ID, instanceId: "gw-same", gatewayVersion: "1.1.0+local", lastSeenAt: RECENT },
    { tenantId: FOREIGN_TENANT_ID, instanceId: "gw-foreign", gatewayVersion: "0.1.0", lastSeenAt: RECENT },
  ],
}

function query(projection: Record<string, unknown> | undefined) {
  let rows: Record<string, unknown>[] = []
  const result = () => Promise.resolve(projectRows(rows, projection))
  const chain = {
    from: (table: Table) => {
      rows = tables[getTableName(table)] ?? []
      return chain
    },
    where: (condition: SQL) => {
      rows = rows.filter((row) => rowMatches(row, condition))
      return chain
    },
    orderBy: () => chain,
    limit: () => result(),
    then: (resolve: (value: unknown) => unknown, reject?: (reason: unknown) => unknown) => result().then(resolve, reject),
  }
  return chain
}

const fakeDb = () => ({
  select: (projection?: Record<string, unknown>) => query(projection),
  selectDistinctOn: (_on: unknown, projection?: Record<string, unknown>) => query(projection),
})

import * as __actualAuth from "#lib/server/auth.ts"
mock.module("#lib/server/auth.ts", () => ({ ...__actualAuth, requireAuth: access.requireAuth, requireRole: access.requireRole }))

import * as __actualDepartmentAuth from "#lib/server/department-auth.ts"
mock.module("#lib/server/department-auth.ts", () => ({
  ...__actualDepartmentAuth,
  requireAnyPermission: access.requireAnyPermission,
}))

mock.module("#db", () => ({
  db: fakeDb,
  withTenantDbTransaction: async (tenantId: string, callback: (tx: ReturnType<typeof fakeDb>) => Promise<unknown>) => {
    tenantScopes.push(tenantId)
    return callback(fakeDb())
  },
}))

const previousVersion = process.env.ADMIN_CONSOLE_VERSION
process.env.ADMIN_CONSOLE_VERSION = "1.1.0"

const { GET } = await import("./+server")

const event = (search = "") => routeEvent(`http://localhost/api/v1/fleet-compatibility${search}`)

type Body = {
  data: {
    adminConsole: { version: string; comparable: boolean; consoleContract: number; engineContract: number }
    gateways: Array<{ instanceId: string; version: string; status: string }>
    clients: Record<string, number>
    signals: Array<Record<string, unknown>>
  }
}

describe("GET /api/v1/fleet-compatibility", () => {
  afterAll(() => {
    if (previousVersion === undefined) delete process.env.ADMIN_CONSOLE_VERSION
    else process.env.ADMIN_CONSOLE_VERSION = previousVersion
  })

  beforeEach(() => {
    tenantScopes.length = 0
    access.signIn(principal({ flags: { view_fleet: true } }))
  })

  it("returns 401 when unauthenticated", async () => {
    access.signOut()
    expect((await GET(event())).status).toBe(401)
    expect(tenantScopes).toEqual([])
  })

  it("returns 403 without a fleet permission", async () => {
    access.signIn(principal({ flags: { use_agent: true } }))
    expect((await GET(event())).status).toBe(403)
    expect(tenantScopes).toEqual([])
  })

  it.each([{ view_fleet: true }, { view_all_usage: true }, { manage_devices: true }])("allows %p", async (flags) => {
    access.signIn(principal({ flags }))
    expect((await GET(event())).status).toBe(200)
  })

  it("refuses any query parameter with 400", async () => {
    expect((await GET(event("?tenantId=" + FOREIGN_TENANT_ID))).status).toBe(400)
  })

  it("summarises this console, its gateways and its clients, no-store", async () => {
    const response = await GET(event())
    expect(response.headers.get("cache-control")).toBe("no-store")
    const { data } = (await response.json()) as Body
    expect(data.adminConsole).toEqual({
      version: "1.1.0",
      comparable: true,
      consoleContract: ConsoleContract.CURRENT,
      engineContract: REQUIRED_ENGINE_CONTRACT,
    })
    expect(Object.fromEntries(data.gateways.map((gateway) => [gateway.instanceId, gateway.status]))).toEqual({
      "gw-old": "update_available",
      "gw-new": "console_update_required",
      "gw-same": "up_to_date",
    })
    expect(data.clients).toEqual({
      update_required: 1,
      console_update_required: 2,
      update_available: 1,
      up_to_date: 1,
      unknown: 0,
      total: 5,
    })
    expect(data.signals).toEqual([
      {
        source: "audit_batch",
        reason: "audit_content_unknown",
        agentType: "desktop",
        clientVersion: "1.1.0",
        seenCount: 3,
        lastSeenAt: RECENT.toISOString(),
      },
    ])
  })

  it("never returns another tenant's clients, signals or gateways", async () => {
    const { data } = (await (await GET(event())).json()) as Body
    expect(data.gateways.some((gateway) => gateway.instanceId === "gw-foreign")).toBe(false)
    expect(data.signals.some((signal) => signal.reason === "config_contract_newer")).toBe(false)
    expect(tenantScopes.every((scope) => scope === HOME_TENANT_ID)).toBe(true)
    expect(JSON.stringify(data)).not.toContain(FOREIGN_USER)
    expect(JSON.stringify(data)).not.toContain("9.0.0")
  })

  it("leaves user ids and device keys out of the signals", async () => {
    const { data } = (await (await GET(event())).json()) as Body
    expect(Object.keys(data.signals[0] ?? {})).not.toContain("userId")
    expect(Object.keys(data.signals[0] ?? {})).not.toContain("deviceKey")
  })
})
