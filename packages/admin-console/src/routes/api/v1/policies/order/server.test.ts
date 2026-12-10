import { beforeEach, describe, expect, mock, test } from "bun:test"
import { ApiError } from "#lib/server/api-utils.ts"

const TENANT = "a0000000-0000-4000-8000-000000000001"
const A = "a0000000-0000-4000-8000-0000000000a1"
const B = "a0000000-0000-4000-8000-0000000000b2"
const C = "a0000000-0000-4000-8000-0000000000c3"

type AuthMode = "ok" | "unauthenticated" | "forbidden"

const state = {
  auth: "ok" as AuthMode,
  current: [A, B, C],
  calls: [] as { tenantId: string; order: string[] }[],
  changes: [] as Record<string, unknown>[],
  published: [] as string[],
  scope: null as string | null,
  failAudit: false,
  applied: [] as string[],
}

mock.module("#lib/server/auth.ts", () => ({
  requireRole: async (_request: Request, role: unknown) => {
    if (state.auth === "unauthenticated") throw new ApiError(401, "Authentication failed")
    if (state.auth === "forbidden" || role !== "manage_security") throw new ApiError(403, "Insufficient permissions")
    return { tenantId: TENANT, userId: "admin", email: "admin@example.com", roles: [], session: null }
  },
}))

mock.module("#lib/server/console-change.ts", () => ({
  recordConsoleChangeAtomically: async (
    _auth: unknown,
    _request: Request,
    status: number,
    change: Record<string, unknown>,
  ) => {
    if (state.scope !== TENANT) throw new Error("audit recorded outside the tenant transaction")
    if (state.failAudit) throw new Error("audit unavailable")
    state.changes.push({ status, ...change })
  },
}))

mock.module("#db", () => ({
  withTenantDbTransaction: async <T>(tenantId: string, run: () => Promise<T>): Promise<T> => {
    state.scope = tenantId
    const committed = state.applied
    try {
      return await run()
    } catch (error) {
      state.applied = committed
      throw error
    } finally {
      state.scope = null
    }
  },
}))

mock.module("#lib/server/config-publisher.ts", () => ({
  ConfigPublisher: {
    publishConfigChanged: (tenantId: string, source: string) => {
      state.published.push(`${tenantId}:${source}`)
    },
  },
}))

mock.module("#lib/server/policy-priority.ts", () => ({
  reorderPolicies: async (tenantId: string, order: string[]) => {
    state.calls.push({ tenantId, order })
    const sorted = [...state.current].sort()
    if (order.length !== state.current.length || [...order].sort().join() !== sorted.join()) {
      throw new ApiError(409, "The policy list changed since this page loaded.", "policy_order_stale")
    }
    const moved = order
      .map((id, index) => ({ id, from: state.current.indexOf(id), to: index }))
      .filter((change) => change.from !== change.to)
    state.applied = [...order]
    return { before: state.current, after: order, moved }
  },
}))

const route = await import("./+server")
const { requiresCsrfCheck } = await import("#lib/server/request-path.ts")

const put = (body: unknown) =>
  route.PUT({
    request: new Request("http://localhost/api/v1/policies/order", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  } as never)

describe("policy order route", () => {
  beforeEach(() => {
    state.auth = "ok"
    state.current = [A, B, C]
    state.calls = []
    state.changes = []
    state.published = []
    state.scope = null
    state.failAudit = false
    state.applied = [...state.current]
  })

  test("reorders the caller's tenant, audits which policies moved and publishes the change once", async () => {
    const response = await put({ policyIds: [C, A, B] })
    expect(response.status).toBe(200)
    expect(state.calls).toEqual([{ tenantId: TENANT, order: [C, A, B] }])
    expect(state.published).toEqual([`${TENANT}:policies`])
    expect(state.changes).toHaveLength(1)
    expect(state.changes[0]).toMatchObject({
      status: 200,
      resource: "policies",
      action: "policy.reordered",
      before: { order: [A, B, C] },
      after: { order: [C, A, B] },
      fields: ["order"],
    })
    const moved = (state.changes[0]?.details as { moved: { policyId: string }[] }).moved.map((entry) => entry.policyId)
    expect(moved).toEqual([C, A, B])
  })

  test("never lets the order response be cached, on success or refusal", async () => {
    const moved = await put({ policyIds: [C, A, B] })
    expect(moved.headers.get("Cache-Control")).toBe("no-store")
    const stale = await put({ policyIds: [A, B] })
    expect(stale.status).toBe(409)
    expect(stale.headers.get("Cache-Control")).toBe("no-store")
  })

  test("refuses another tenant's policy id as a stale order and changes nothing", async () => {
    const foreign = "f9000000-0000-4000-8000-0000000000f9"
    const response = await put({ policyIds: [A, B, foreign] })
    expect(response.status).toBe(409)
    expect(state.calls).toEqual([{ tenantId: TENANT, order: [A, B, foreign] }])
    expect(state.changes).toEqual([])
    expect(state.published).toEqual([])
  })

  test("rolls the reorder back and publishes nothing when its audit row cannot be written", async () => {
    state.failAudit = true
    const response = await put({ policyIds: [C, A, B] })
    expect(response.status).toBe(500)
    expect(state.applied).toEqual([A, B, C])
    expect(state.changes).toEqual([])
    expect(state.published).toEqual([])
  })

  test("an unchanged order writes no audit and publishes nothing", async () => {
    expect((await put({ policyIds: [A, B, C] })).status).toBe(200)
    expect(state.changes).toEqual([])
    expect(state.published).toEqual([])
  })

  test("refuses a stale order with 409 so a concurrent change is not overwritten", async () => {
    const response = await put({ policyIds: [A, B] })
    expect(response.status).toBe(409)
    expect((await response.json()).error.code).toBe("policy_order_stale")
    expect(state.changes).toEqual([])
    expect(state.published).toEqual([])
  })

  test("validates the body: ids, duplicates, unknown fields, empty lists", async () => {
    for (const body of [
      { policyIds: ["not-a-uuid"] },
      { policyIds: [A, A] },
      { policyIds: [] },
      { policyIds: [A], extra: true },
      { order: [A] },
    ]) {
      expect((await put(body)).status).toBe(400)
    }
    expect(state.calls).toEqual([])
  })

  test("returns 401 unauthenticated and 403 without the security permission", async () => {
    state.auth = "unauthenticated"
    expect((await put({ policyIds: [A, B, C] })).status).toBe(401)
    state.auth = "forbidden"
    expect((await put({ policyIds: [A, B, C] })).status).toBe(403)
    expect(state.calls).toEqual([])
  })

  test("requires the CSRF token", () => {
    expect(requiresCsrfCheck("/api/v1/policies/order", "PUT")).toBe(true)
  })
})
