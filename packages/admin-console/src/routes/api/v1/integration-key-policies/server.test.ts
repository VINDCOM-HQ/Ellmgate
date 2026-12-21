import { afterAll, beforeEach, describe, expect, it, mock } from "bun:test"
import { PgDialect } from "drizzle-orm/pg-core"
import type { SQL } from "drizzle-orm"
import { ApiError } from "@vindcom/platform-core/http/api-error"
import * as actualDb from "#db"
import * as actualKeys from "#lib/server/integration-access-key.ts"

const TENANT = "a0000000-0000-4000-8000-000000000001"
const POLICY = "b0000000-0000-4000-8000-000000000002"
const APPROVAL = "c0000000-0000-4000-8000-000000000003"
const PERSON = "d0000000-0000-4000-8000-000000000004"
const ROLE = "e0000000-0000-4000-8000-000000000005"
const ROOT = "http://localhost/api/v1/integration-key-policies"
const CONFIG = {
  label: "workflow the administrator approved",
  roleIds: [ROLE],
  allowedModelIds: ["openai:gpt-4o"],
  mcpServerNames: ["workflow"],
  expiresInHours: 720,
}

type Row = Record<string, unknown>
const writes: Row[] = []
const conditions: unknown[][] = []
const transactions: string[] = []
const order: string[] = []
let selected: Row[] = []
let result: Row[] = []
let canManage: boolean
let inTransaction = false

const recordAudit = mock(async () => {
  expect(inTransaction).toBe(true)
})
const assertHuman = mock(async (_tenant: string, _person: string) => {
  order.push("human")
})
const assertRoles = mock(async () => undefined)
const assertServers = mock(async () => undefined)
const requireRole = mock(async (_request: Request, permission: string | readonly string[]) => {
  if (permission === "manage_ai" && !canManage) throw new ApiError(403, "Forbidden")
  return { tenantId: TENANT, userId: PERSON, roles: [] }
})
const dialect = new PgDialect()

function dbMock() {
  const query = {
    from: () => query,
    where: (condition: SQL) => {
      conditions.push(dialect.sqlToQuery(condition).params)
      return query
    },
    for: async (mode: string) => {
      order.push(mode)
      return selected
    },
    values: (row: Row) => {
      order.push("write")
      writes.push(row)
      return query
    },
    set: (row: Row) => query.values(row),
    onConflictDoNothing: () => query,
    returning: async () => result,
    orderBy: async () => selected,
  }
  return { select: () => query, insert: () => query, update: () => query }
}

mock.module("#db", () => ({
  ...actualDb,
  withTenantDbTransaction: async (tenantId: string, work: (tx: ReturnType<typeof dbMock>) => Promise<unknown>) => {
    transactions.push(tenantId)
    inTransaction = true
    try {
      return await work(dbMock())
    } finally {
      inTransaction = false
    }
  },
}))
mock.module("#lib/server/auth.ts", () => ({ requireRole }))
mock.module("#lib/server/console-change.ts", () => ({ recordCredentialChange: recordAudit }))
mock.module("#lib/server/integration-access-key.ts", () => ({
  ...actualKeys,
  assertAssignableHumanUser: assertHuman,
  assertActivatableMcpServerNames: assertServers,
}))
mock.module("#lib/server/integration-key-roles.ts", () => ({
  IntegrationKeyRoles: { assertAssignable: assertRoles },
}))

const policyCollection = await import("./+server")
const policy = await import("./[id]/+server")
const approvals = await import("./[id]/approvals/+server")
const approval = await import("./[id]/approvals/[approvalId]/+server")

function call(method: string, suffix = "", body?: unknown) {
  return {
    request: new Request(`${ROOT}${suffix}`, {
      method,
      headers: { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    params: { id: POLICY, approvalId: APPROVAL },
  } as never
}

describe("integration key policy administration", () => {
  beforeEach(() => {
    canManage = true
    writes.length = 0
    conditions.length = 0
    order.length = 0
    transactions.length = 0
    selected = []
    result = []
    for (const fn of [requireRole, recordAudit, assertHuman, assertRoles, assertServers]) fn.mockClear()
  })

  it("allows configuration viewers to read and rejects all policy and approval writes", async () => {
    canManage = false
    expect((await policyCollection.GET(call("GET"))).status).toBe(200)
    expect(requireRole).toHaveBeenCalledWith(expect.any(Request), ["manage_ai", "view_configuration"])
    for (const response of [
      await policyCollection.POST(call("POST", "", CONFIG)),
      await policy.PATCH(call("PATCH", `/${POLICY}`, { enabled: false })),
      await approvals.POST(call("POST", `/${POLICY}/approvals`, { userId: PERSON })),
      await approval.PATCH(call("PATCH", `/${POLICY}/approvals/${APPROVAL}`, { enabled: false })),
    ]) {
      expect(response.status).toBe(403)
    }
    expect(transactions).toEqual([TENANT])
    expect(writes).toEqual([])
  })

  it("requires explicit scope and a bounded lifetime and rejects caller-supplied deployment identity", async () => {
    for (const body of [
      { ...CONFIG, allowedModelIds: [] },
      { ...CONFIG, expiresInHours: 0 },
      { ...CONFIG, expiresInHours: 8761 },
      { ...CONFIG, tenantId: TENANT },
    ]) {
      expect((await policyCollection.POST(call("POST", "", body))).status).toBe(400)
    }
    expect(transactions).toEqual([])
  })

  it("validates role and MCP scope and records policy creation without the free-text label", async () => {
    result = [{ ...CONFIG, id: POLICY, enabled: true }]
    const response = await policyCollection.POST(call("POST", "", CONFIG))

    expect(response.status).toBe(201)
    expect(response.headers.get("location")).toBe(`/api/v1/integration-key-policies/${POLICY}`)
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect(assertRoles).toHaveBeenCalledWith(TENANT, [ROLE])
    expect(assertServers).toHaveBeenCalledWith(TENANT, ["workflow"])
    expect(writes).toEqual([expect.objectContaining({ ...CONFIG, tenantId: TENANT })])
    expect(recordAudit).toHaveBeenCalledTimes(1)
    expect(JSON.stringify(recordAudit.mock.calls)).not.toContain(CONFIG.label)
  })

  it("locks the enabled policy before validating and approving its human user", async () => {
    selected = [{ enabled: true }]
    result = [{ id: APPROVAL, policyId: POLICY, userId: PERSON, enabled: true }]

    expect((await approvals.POST(call("POST", `/${POLICY}/approvals`, { userId: PERSON }))).status).toBe(201)
    expect(order).toEqual(["update", "human", "write"])
    expect(conditions).toEqual([[TENANT, POLICY]])
    expect(assertHuman).toHaveBeenCalledWith(TENANT, PERSON)
    expect(writes).toEqual([{ id: expect.any(String), tenantId: TENANT, policyId: POLICY, userId: PERSON }])
    expect(recordAudit).toHaveBeenCalledTimes(1)
  })

  it("refuses a disabled parent and an already active approval", async () => {
    selected = [{ enabled: false }]
    const event = () => call("POST", `/${POLICY}/approvals`, { userId: PERSON })
    expect((await approvals.POST(event())).status).toBe(409)
    expect(assertHuman).not.toHaveBeenCalled()
    expect(writes).toEqual([])

    selected = [{ enabled: true }]
    expect((await approvals.POST(event())).status).toBe(409)
    expect(recordAudit).not.toHaveBeenCalled()
  })

  it("disables a policy in its configured deployment without accepting other edits", async () => {
    expect((await policy.PATCH(call("PATCH", `/${POLICY}`, { enabled: false, label: "renamed" }))).status).toBe(400)
    expect(transactions).toEqual([])

    selected = [{ id: POLICY, enabled: true }]
    result = [{ id: POLICY, enabled: false }]
    expect((await policy.PATCH(call("PATCH", `/${POLICY}`, { enabled: false }))).status).toBe(200)
    expect(order).toEqual(["update", "write"])
    expect(conditions).toEqual([
      [TENANT, POLICY],
      [TENANT, POLICY],
    ])
    expect(writes).toEqual([{ enabled: false }])
    expect(recordAudit).toHaveBeenCalledTimes(1)
  })

  it("limits lifecycle changes to a disable and skips a duplicate audit event", async () => {
    const change = (enabled: boolean) => call("PATCH", `/${POLICY}/approvals/${APPROVAL}`, { enabled })
    expect((await approval.PATCH(change(true))).status).toBe(400)
    expect(transactions).toEqual([])

    selected = [{ id: APPROVAL, enabled: true }]
    result = [{ id: APPROVAL, enabled: false }]
    expect((await approval.PATCH(change(false))).status).toBe(200)
    expect(conditions).toEqual([
      [TENANT, POLICY, APPROVAL],
      [TENANT, POLICY, APPROVAL],
    ])
    expect(writes).toEqual([{ enabled: false }])
    expect(recordAudit).toHaveBeenCalledTimes(1)

    selected = result
    expect((await approval.PATCH(change(false))).status).toBe(200)
    expect(writes).toHaveLength(1)
    expect(recordAudit).toHaveBeenCalledTimes(1)
  })
})

afterAll(() => mock.restore())
