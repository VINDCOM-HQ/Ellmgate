import { beforeEach, describe, expect, mock, test } from "bun:test"
import { ApiError } from "#lib/server/api-utils.ts"
import { EnterpriseEditionRequired } from "#lib/server/enterprise/errors.ts"

const TENANT = "a0000000-0000-4000-8000-000000000001"
const USER = "b0000000-0000-4000-8000-000000000002"

let serviceAuthorised = true
let quotaResult: Record<string, unknown> = { allowed: true, remainingTokens: 10 }
const evaluateQuota = mock(async () => quotaResult)

mock.module("#lib/server/gateway-auth.ts", () => ({
  requireGatewayService: () => {
    if (!serviceAuthorised) throw new ApiError(401, "Unauthorized")
  },
}))
mock.module("#lib/server/gateway-tenant.ts", () => ({ gatewayDeploymentTenantId: async () => TENANT }))
let suspendedAt: Date | null = null
let idpUserId = "oid-human"
let budgetExhausted = false
let evaluationsEdition: "installed" | "absent" | "broken" = "installed"
const budgetCheck = mock(async () =>
  budgetExhausted ? { exhausted: true, code: "eval_budget_exhausted" } : { exhausted: false },
)
const resolveEffectiveRoleIds = mock(async () => ["role-admin"])
mock.module("#lib/server/gateway-user.ts", () => ({
  resolveGatewayUserId: async () => ({ id: USER, suspendedAt, idpUserId }),
}))
mock.module("#lib/server/gateway-roles.ts", () => ({
  parseGroupsHeader: () => [],
  parseActingRoleIdsHeader: () => [],
  parsePrincipalHeader: () => USER,
  resolveEffectiveRoleIds,
}))
mock.module("#lib/server/enterprise/loaders/evaluations.ts", () => ({
  requireEvaluations: async () => {
    if (evaluationsEdition === "absent") throw new EnterpriseEditionRequired()
    if (evaluationsEdition === "broken") throw new ApiError(503, "Evaluations are temporarily unavailable.")
    return { budget: { check: budgetCheck, reservationLimits: async () => [] } }
  },
}))
mock.module("#lib/server/gateway-quota.ts", () => ({ evaluateQuota }))

const { POST } = await import("./+server")

async function call(body: unknown = { modelId: "gpt-4o" }) {
  return POST({
    request: new Request("http://localhost", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
    params: { tenantId: TENANT, userId: USER },
  } as never)
}

describe("gateway quota/checks", () => {
  beforeEach(() => {
    serviceAuthorised = true
    quotaResult = { allowed: true, remainingTokens: 10 }
    suspendedAt = null
    idpUserId = "oid-human"
    budgetExhausted = false
    evaluationsEdition = "installed"
    budgetCheck.mockClear()
    evaluateQuota.mockClear()
    resolveEffectiveRoleIds.mockClear()
  })

  test("applies only tenant wide limits to the evaluation service principal", async () => {
    idpUserId = "service:evaluations"
    const response = await call()
    expect(response.status).toBe(200)
    expect(resolveEffectiveRoleIds).not.toHaveBeenCalled()
    expect(evaluateQuota).toHaveBeenCalledWith(TENANT, USER, [])
    expect(budgetCheck).toHaveBeenCalledWith(TENANT, USER)
  })

  test("denies the evaluation service principal once the monthly budget is spent", async () => {
    idpUserId = "service:evaluations"
    budgetExhausted = true
    expect((await (await call()).json()).data).toEqual({
      allowed: false,
      remainingTokens: 0,
      code: "eval_budget_exhausted",
      limit: null,
    })
    expect(evaluateQuota).not.toHaveBeenCalled()
  })

  test("refuses the evaluation service principal with license_required in Community", async () => {
    idpUserId = "service:evaluations"
    evaluationsEdition = "absent"
    const response = await call()
    expect(response.status).toBe(403)
    expect((await response.json()).error.code).toBe("license_required")
    expect(evaluateQuota).not.toHaveBeenCalled()
  })

  test("answers 503 for the evaluation service principal when the Enterprise module is broken", async () => {
    idpUserId = "service:evaluations"
    evaluationsEdition = "broken"
    expect((await call()).status).toBe(503)
    expect(evaluateQuota).not.toHaveBeenCalled()
  })

  test("never consults the evaluations module for human users, even in Community", async () => {
    evaluationsEdition = "absent"
    const response = await call()
    expect(response.status).toBe(200)
    expect(budgetCheck).not.toHaveBeenCalled()
    expect(evaluateQuota).toHaveBeenCalledWith(TENANT, USER, ["role-admin"])
  })

  test("resolves role scoped limits for human users", async () => {
    await call()
    expect(resolveEffectiveRoleIds).toHaveBeenCalled()
    expect(evaluateQuota).toHaveBeenCalledWith(TENANT, USER, ["role-admin"])
  })

  test("denies a suspended user with account_suspended before evaluating limits", async () => {
    suspendedAt = new Date("2026-10-05T00:00:00Z")
    const body = (await (await call()).json()).data
    expect(body).toEqual({
      allowed: false,
      remainingTokens: 0,
      code: "account_suspended",
      limit: null,
    })
    expect(evaluateQuota).not.toHaveBeenCalled()
  })

  test("returns 401 without the gateway service credential", async () => {
    serviceAuthorised = false
    expect((await call()).status).toBe(401)
  })

  test("returns allowed with no limit detail", async () => {
    expect((await (await call()).json()).data).toEqual({
      allowed: true,
      remainingTokens: 10,
      code: null,
      limit: null,
    })
  })

  test("returns quota_exceeded with name, kind and blockedUntil", async () => {
    quotaResult = {
      allowed: false,
      remainingTokens: 0,
      limit: { name: "Team", kind: "cost", blockedUntil: "2026-11-01T00:00:00.000Z" },
    }
    const body = (await (await call()).json()).data
    expect(body.allowed).toBe(false)
    expect(body.code).toBe("quota_exceeded")
    expect(body.limit).toEqual({ name: "Team", kind: "cost", blockedUntil: "2026-11-01T00:00:00.000Z" })
    expect(body).not.toHaveProperty("reason")
  })

  test("the decision carries a closed code and never free text", async () => {
    const { GatewayUsageApi } = await import("@vindcom/platform-core/internal-api/gateway-usage")
    const decision = { allowed: false, remainingTokens: 0, code: "quota_exceeded", limit: null }
    expect(GatewayUsageApi.QuotaDecision.safeParse(decision).success).toBe(true)
    expect(GatewayUsageApi.QuotaDecision.safeParse({ ...decision, code: "Limit reached" }).success).toBe(false)
    expect(GatewayUsageApi.QuotaDecision.safeParse({ ...decision, reason: "Limit reached" }).success).toBe(false)
    expect(
      GatewayUsageApi.QuotaDecision.safeParse({
        ...decision,
        limit: { name: "Team", kind: "spend", blockedUntil: null },
      }).success,
    ).toBe(false)
  })

  test("rejects an invalid body", async () => {
    expect((await call({ modelId: 5 })).status).toBe(400)
  })
})
