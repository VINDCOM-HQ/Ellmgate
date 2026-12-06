import { beforeEach, describe, expect, it, mock } from "bun:test"
import { ApiError } from "#lib/server/api-utils.ts"
const TENANT = "a0000000-0000-4000-8000-000000000001"
const USER = "b0000000-0000-4000-8000-000000000001"
let calls: Array<Record<string, unknown>> = []
let outcome: Record<string, unknown> = { settled: false, reason: "reservation_not_found" }
mock.module("#lib/server/gateway-auth.ts", () => ({
  requireGatewayService: (request: Request) => {
    if (request.headers.get("x-test-service") !== "valid") throw new ApiError(401, "Unauthorized")
  },
}))
let deploymentConfigured = true
mock.module("#lib/server/gateway-tenant.ts", () => ({
  gatewayDeploymentTenantId: async () => {
    if (!deploymentConfigured) throw new ApiError(503, "Deployment tenant is not configured")
    return TENANT
  },
}))
mock.module("#lib/server/gateway-user.ts", () => ({ resolveGatewayUserId: async () => ({ id: USER }) }))
mock.module("#lib/server/gateway-budget-reservation.ts", () => ({
  settleCallerBudget: async (input: Record<string, unknown>) => {
    calls.push(input)
    return outcome
  },
}))
const { POST } = await import("./+server")
const body = { reservationId: "c0000000-0000-4000-8000-000000000001", inputTokens: 10, outputTokens: 10 }
const invoke = (payload: unknown = body, authorized = true) =>
  POST({
    request: new Request("http://localhost", {
      method: "POST",
      headers: { "content-type": "application/json", ...(authorized ? { "x-test-service": "valid" } : {}) },
      body: JSON.stringify(payload),
    }),
    params: { userId: USER },
  } as never)
describe("gateway ordinary settlement service boundary", () => {
  beforeEach(() => {
    calls = []
    outcome = { settled: false, reason: "reservation_not_found" }
  })
  it("denies absent service credentials and fails closed without a deployment tenant", async () => {
    expect((await invoke(body, false)).status).toBe(401)
    deploymentConfigured = false
    expect((await invoke(body, true)).status).toBe(503)
    deploymentConfigured = true
    expect(calls).toHaveLength(0)
  })
  it("rejects scope injection and invalid actual usage", async () => {
    expect((await invoke({ ...body, userId: "other" })).status).toBe(400)
    expect((await invoke({ ...body, inputTokens: -1 })).status).toBe(400)
    expect(calls).toHaveLength(0)
  })
  it("binds settlement to the resolved user and preserves unknown usage", async () => {
    const missing = await invoke({ ...body, inputTokens: null, outputTokens: null })
    expect(missing.status).toBe(404)
    expect((await missing.json()).error.code).toBe("reservation_not_found")
    expect(calls[0]).toMatchObject({
      tenantId: TENANT,
      userId: USER,
      actualInputTokens: null,
      actualOutputTokens: null,
    })
  })
  it("answers 200 with whether the settlement was already applied", async () => {
    outcome = { settled: true, idempotent: false }
    const first = await invoke()
    expect(first.status).toBe(200)
    expect(await first.json()).toEqual({ data: { idempotent: false } })
    outcome = { settled: true, idempotent: true }
    expect(await (await invoke()).json()).toEqual({ data: { idempotent: true } })
  })
  it("refuses a conflicting settlement 409 and unknown usage 422", async () => {
    outcome = { settled: false, reason: "settlement_conflict" }
    const conflict = await invoke()
    expect(conflict.status).toBe(409)
    expect((await conflict.json()).error.code).toBe("settlement_conflict")
    outcome = { settled: false, reason: "actual_usage_unknown" }
    const unknown = await invoke()
    expect(unknown.status).toBe(422)
    expect((await unknown.json()).error.code).toBe("actual_usage_unknown")
  })
})
