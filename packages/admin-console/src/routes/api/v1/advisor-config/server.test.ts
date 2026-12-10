import { describe, it, expect, mock, beforeEach } from "bun:test"
import {
  HOME_TENANT_ID,
  adminPrincipal,
  createAccessSimulator,
  principal,
  routeEvent,
} from "#lib/server/route-access.test-fixture.ts"

const access = createAccessSimulator()

type Row = Record<string, unknown>

const state: {
  row: Row | undefined
  inserted: Row[]
  updateSets: Row[]
  audits: Array<{ action: string; details: unknown }>
} = { row: undefined, inserted: [], updateSets: [], audits: [] }

function storedRow(overrides: Row = {}): Row {
  return {
    id: "c1000000-0000-4000-8000-000000000001",
    tenantId: HOME_TENANT_ID,
    enabled: true,
    sensitivity: "balanced",
    checkCategories: ["security_risks"],
    safeCommandCategories: [],
    model: null,
    maxTokens: 200,
    highRiskTools: [],
    createdAt: new Date("2026-01-01T00:00:00Z"),
    updatedAt: new Date("2026-01-01T00:00:00Z"),
    ...overrides,
  }
}

import * as __actualAuth from "#lib/server/auth.ts"
mock.module("#lib/server/auth.ts", () => ({
  ...__actualAuth,
  requireAuth: access.requireAuth,
  requireRole: access.requireRole,
}))

import * as __actualLicense from "#lib/server/license-features.ts"
mock.module("#lib/server/license-features.ts", () => ({
  ...__actualLicense,
  requireLicenseFeature: async () => undefined,
}))

mock.module("#lib/server/audit.ts", () => ({
  auditLog: async (_auth: unknown, _request: unknown, _status: number, entry: { action: string; details: unknown }) => {
    state.audits.push({ action: entry.action, details: entry.details })
  },
}))

mock.module("#lib/server/config-publisher.ts", () => ({
  ConfigPublisher: { publishConfigChanged: () => undefined },
}))

function selectChain() {
  const rows = () => (state.row ? [state.row] : [])
  const chain = {
    from: () => chain,
    where: () => chain,
    limit: () => chain,
    for: () => Promise.resolve(rows()),
    catch: () => Promise.resolve(rows()),
    then: (onFulfilled: (value: Row[]) => unknown) => Promise.resolve(rows()).then(onFulfilled),
  }
  return chain
}

const fakeTx = {
  select: () => selectChain(),
  insert: () => ({
    values: (values: Row) => ({
      onConflictDoUpdate: async ({ set }: { set: Row }) => {
        state.inserted.push(values)
        state.updateSets.push(set)
        state.row = state.row ? { ...state.row, ...set } : storedRow(values)
      },
    }),
  }),
}

mock.module("#db", () => ({
  db: () => ({
    select: () => selectChain(),
    transaction: async (run: (tx: typeof fakeTx) => Promise<unknown>) => run(fakeTx),
  }),
}))

const { GET, PATCH } = await import("./+server")

function putEvent(body: unknown) {
  return routeEvent("http://localhost/api/v1/advisor-config", {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  })
}

beforeEach(() => {
  state.row = undefined
  state.inserted = []
  state.updateSets = []
  state.audits = []
  access.signIn(adminPrincipal())
})

describe("GET /api/v1/advisor-config", () => {
  it("returns 401 when unauthenticated", async () => {
    access.signOut()
    expect((await GET(routeEvent("http://localhost/api/v1/advisor-config"))).status).toBe(401)
  })

  it("returns 403 for a non-admin", async () => {
    access.signIn(principal({ flags: { use_agent: true } }))
    expect((await GET(routeEvent("http://localhost/api/v1/advisor-config"))).status).toBe(403)
  })

  it("returns an empty extra high-risk tool list by default", async () => {
    const body = (await (await GET(routeEvent("http://localhost/api/v1/advisor-config"))).json()) as {
      data: { highRiskTools: string[] }
    }
    expect(body.data.highRiskTools).toEqual([])
  })

  it("returns the stored extra high-risk tools", async () => {
    state.row = storedRow({ highRiskTools: ["deploy_prod"] })
    const body = (await (await GET(routeEvent("http://localhost/api/v1/advisor-config"))).json()) as {
      data: { highRiskTools: string[] }
    }
    expect(body.data.highRiskTools).toEqual(["deploy_prod"])
  })
})

describe("PATCH /api/v1/advisor-config highRiskTools", () => {
  it("rejects a non-admin with 403 and writes nothing", async () => {
    access.signIn(principal({ flags: { use_agent: true } }))
    const res = await PATCH(putEvent({ highRiskTools: ["deploy_prod"] }))
    expect(res.status).toBe(403)
    expect(state.inserted).toHaveLength(0)
  })

  it("saves trimmed names with case-insensitive dedupe", async () => {
    state.row = storedRow()
    const res = await PATCH(putEvent({ highRiskTools: [" Deploy_Prod ", "deploy_prod", "mcp:infra.drop_db"] }))
    expect(res.status).toBe(200)
    const body = (await res.json()) as { data: { highRiskTools: string[] } }
    expect(body.data.highRiskTools).toEqual(["Deploy_Prod", "mcp:infra.drop_db"])
    expect(state.updateSets[0]).toEqual({ highRiskTools: ["Deploy_Prod", "mcp:infra.drop_db"] })
  })

  it("audits the high-risk tool change", async () => {
    state.row = storedRow({ highRiskTools: ["old_tool"] })
    await PATCH(putEvent({ highRiskTools: ["new_tool"] }))
    expect(state.audits).toHaveLength(1)
    expect(state.audits[0]?.action).toBe("advisor_config.update")
    expect(state.audits[0]?.details).toEqual(
      expect.objectContaining({ change: { v: 1, fields: ["highRiskTools"], masked: [] } }),
    )
    expect(JSON.stringify(state.audits[0]?.details)).not.toContain("new_tool")
    expect(JSON.stringify(state.audits[0]?.details)).not.toContain("old_tool")
  })

  it.each([[["rm -rf"]], [["../etc"]], [["tool\u0000name"]], [[""]], [["x".repeat(129)]], [["_leading_underscore"]]])(
    "rejects invalid tool names %p with 400",
    async (names) => {
      const res = await PATCH(putEvent({ highRiskTools: names }))
      expect(res.status).toBe(400)
      expect(state.inserted).toHaveLength(0)
    },
  )

  it("rejects more than 50 distinct names with 400", async () => {
    const names = Array.from({ length: 51 }, (_, i) => `tool_${i}`)
    const res = await PATCH(putEvent({ highRiskTools: names }))
    expect(res.status).toBe(400)
  })

  it("accepts more than 50 entries when duplicates collapse to 50 or fewer", async () => {
    const names = [...Array.from({ length: 50 }, (_, i) => `tool_${i}`), "TOOL_0", "Tool_1"]
    const res = await PATCH(putEvent({ highRiskTools: names }))
    expect(res.status).toBe(200)
  })

  it("leaves the stored list untouched when the field is omitted", async () => {
    state.row = storedRow({ highRiskTools: ["deploy_prod"] })
    const res = await PATCH(putEvent({ sensitivity: "strict" }))
    expect(res.status).toBe(200)
    expect(state.updateSets[0]).toEqual({ sensitivity: "strict" })
  })
})
