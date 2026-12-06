import { beforeEach, describe, expect, it, mock } from "bun:test"
import { ApiError } from "#lib/server/api-utils.ts"
import { EnterpriseEditionRequired } from "#lib/server/enterprise/errors.ts"

const TENANT = "a0000000-0000-4000-8000-000000000001"
const USER = "b0000000-0000-4000-8000-000000000001"
let suspended = false
let evaluation = false
let calls: Array<Record<string, unknown>> = []
let evaluationsEdition: "installed" | "absent" | "broken" = "installed"
const RESERVATION = "c1000000-0000-4000-8000-000000000001"
const CREATED = { allowed: true, reservationId: RESERVATION, requiresOutputBound: true, idempotent: false }
let outcome: Record<string, unknown> = CREATED
const BUDGET_LIMIT = { id: "d0000000-0000-4000-8000-000000000001", name: "Budget", maxCostMicroCents: 500 }
const reservationLimits = mock(async () => [BUDGET_LIMIT])
mock.module("#lib/server/enterprise/loaders/evaluations.ts", () => ({
  requireEvaluations: async () => {
    if (evaluationsEdition === "absent") throw new EnterpriseEditionRequired()
    if (evaluationsEdition === "broken") throw new ApiError(503, "Evaluations are temporarily unavailable.")
    return { budget: { check: async () => ({ exhausted: false }), reservationLimits } }
  },
}))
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
mock.module("#lib/server/gateway-user.ts", () => ({
  resolveGatewayUserId: async (_tenantId: string, value: string) => {
    if (value !== USER) throw new ApiError(404, "User not found")
    return {
      id: USER,
      idpUserId: evaluation ? "service:evaluations" : USER,
      suspendedAt: suspended ? new Date() : null,
      enabled: !suspended,
    }
  },
}))
mock.module("#lib/server/gateway-roles.ts", () => ({
  parseGroupsHeader: () => [],
  parseActingRoleIdsHeader: () => [],
  parsePrincipalHeader: (value: string) => value,
  resolveEffectiveRoleIds: async () => ["server-derived-role"],
}))
mock.module("#lib/server/gateway-budget-reservation.ts", () => ({
  reserveCallerBudget: async (input: Record<string, unknown>) => {
    calls.push(input)
    return outcome
  },
}))
const { POST } = await import("./+server")
const KEY = "reservation-key-000000000001"
const body = {
  provider: "provider",
  model: "model",
  estimatedInputTokens: 10,
  estimatedOutputTokens: 10,
}
const invoke = (payload: unknown = body, authorized = true, userId = USER, key: string | null = KEY) =>
  POST({
    request: new Request("http://localhost", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(authorized ? { "x-test-service": "valid" } : {}),
        ...(key === null ? {} : { "idempotency-key": key }),
      },
      body: JSON.stringify(payload),
    }),
    params: { userId },
  } as never)

describe("gateway ordinary reservation service boundary", () => {
  beforeEach(() => {
    calls = []
    suspended = false
    evaluation = false
    evaluationsEdition = "installed"
    reservationLimits.mockClear()
    outcome = CREATED
  })
  it("denies absent service credentials including cookie-only browser callers", async () => {
    expect((await invoke(body, false)).status).toBe(401)
    expect(calls).toHaveLength(0)
  })
  it("fails closed without a deployment tenant and denies unknown user bindings", async () => {
    deploymentConfigured = false
    expect((await invoke(body, true)).status).toBe(503)
    deploymentConfigured = true
    expect((await invoke(body, true, "unknown")).status).toBe(404)
    expect(calls).toHaveLength(0)
  })
  it("rejects body scope injection, invalid token bounds and a body request id", async () => {
    expect((await invoke({ ...body, userId: "other" })).status).toBe(400)
    expect((await invoke({ ...body, estimatedInputTokens: -1 })).status).toBe(400)
    expect((await invoke({ ...body, requestId: "c0000000-0000-4000-8000-000000000001" })).status).toBe(400)
    expect(calls).toHaveLength(0)
  })
  it("requires a well-formed Idempotency-Key and reserves under it", async () => {
    const missing = await invoke(body, true, USER, null)
    expect(missing.status).toBe(400)
    expect((await missing.json()).error.code).toBe("idempotency_key_required")
    expect((await invoke(body, true, USER, "short")).status).toBe(400)
    expect(calls).toHaveLength(0)
    expect((await invoke()).status).toBe(201)
    expect(calls[0]).toMatchObject({ idempotencyKey: KEY })
  })
  it("answers 201 for a new reservation, 200 for a replay and 409 for a reused key", async () => {
    const created = await invoke()
    expect(created.status).toBe(201)
    expect(await created.json()).toEqual({ data: { reservationId: RESERVATION, requiresOutputBound: true } })
    outcome = { ...CREATED, idempotent: true }
    expect((await invoke()).status).toBe(200)
    outcome = { allowed: false, reason: "idempotency_key_reused" }
    const reused = await invoke()
    expect(reused.status).toBe(409)
    expect((await reused.json()).error.code).toBe("idempotency_key_reused")
  })
  it("answers 204 when no quota applies and refuses an exhausted or unestimated request", async () => {
    outcome = { allowed: true, noPolicy: true }
    expect((await invoke()).status).toBe(204)
    outcome = { allowed: false, reason: "budget_exceeded", policyId: "p" }
    const exceeded = await invoke()
    expect(exceeded.status).toBe(429)
    expect(exceeded.headers.get("retry-after")).not.toBeNull()
    expect((await exceeded.json()).error.code).toBe("budget_exceeded")
    outcome = { allowed: false, reason: "insufficient_cost_estimate" }
    const unestimated = await invoke()
    expect(unestimated.status).toBe(422)
    expect((await unestimated.json()).error.code).toBe("insufficient_estimate")
  })
  it("reports the first soft budget warning of the period with the reservation", async () => {
    const budgetWarning = {
      policyId: "e0000000-0000-4000-8000-000000000001",
      scopeType: "user",
      periodType: "daily",
      periodStart: "2026-11-28T00:00:00.000Z",
      limitKind: "requests",
    }
    outcome = { ...CREATED, budgetWarning }
    const created = await invoke()
    expect(created.status).toBe(201)
    expect(await created.json()).toEqual({
      data: { reservationId: RESERVATION, requiresOutputBound: true, budgetWarning },
    })
  })
  it("refuses suspended users 403 before creating a reservation", async () => {
    suspended = true
    const response = await invoke()
    expect(response.status).toBe(403)
    expect((await response.json()).error.code).toBe("account_suspended")
    expect(calls).toHaveLength(0)
  })
  it("passes resolved principal and role bindings only", async () => {
    expect((await invoke()).status).toBe(201)
    expect(calls[0]).toMatchObject({
      tenantId: TENANT,
      userId: USER,
      roleIds: ["server-derived-role"],
      additionalCostLimits: [],
    })
    expect(reservationLimits).not.toHaveBeenCalled()
  })
  it("reserves human users without the evaluations module in Community", async () => {
    evaluationsEdition = "absent"
    expect((await invoke()).status).toBe(201)
    expect(calls).toHaveLength(1)
  })
  it("uses the stored evaluation principal without caller roles and with the module budget as data", async () => {
    evaluation = true
    expect((await invoke()).status).toBe(201)
    expect(reservationLimits).toHaveBeenCalledWith(TENANT, USER)
    expect(calls[0]).toMatchObject({
      tenantId: TENANT,
      userId: USER,
      roleIds: [],
      additionalCostLimits: [BUDGET_LIMIT],
    })
  })
  it("refuses the evaluation principal with license_required in Community", async () => {
    evaluation = true
    evaluationsEdition = "absent"
    const response = await invoke()
    expect(response.status).toBe(403)
    expect((await response.json()).error.code).toBe("license_required")
    expect(calls).toHaveLength(0)
  })
  it("answers 503 for the evaluation principal when the Enterprise module is broken", async () => {
    evaluation = true
    evaluationsEdition = "broken"
    expect((await invoke()).status).toBe(503)
    expect(calls).toHaveLength(0)
  })
})
