import { beforeEach, describe, expect, it, mock } from "bun:test"
import { ApiError } from "#lib/server/api-utils.ts"

const TENANT = "a0000000-0000-4000-8000-000000000001"
const KEY_ID = "b0000000-0000-4000-8000-000000000001"
const RESERVATION = "c1000000-0000-4000-8000-000000000001"
const IDEMPOTENCY_KEY = "budget-reservation-key-0001"
const CREATED = { allowed: true, reservationId: RESERVATION, requiresOutputBound: false, idempotent: false }
let calls: Array<Record<string, unknown>> = []
let outcome: Record<string, unknown> = CREATED

mock.module("#lib/server/gateway-auth.ts", () => ({
  requireGatewayService: (request: Request) => {
    if (request.headers.get("x-test-service") !== "valid") throw new ApiError(401, "Unauthorized")
  },
}))
mock.module("#lib/server/gateway-tenant.ts", () => ({ gatewayDeploymentTenantId: async () => TENANT }))
mock.module("#lib/server/gateway-budget-reservation.ts", () => ({
  reserveGatewayBudget: async (input: Record<string, unknown>) => {
    calls.push(input)
    return outcome
  },
}))

const { POST } = await import("./+server")
const body = { provider: "openai", model: "gpt-5", estimatedInputTokens: 10, estimatedOutputTokens: null }
const invoke = (
  options: { payload?: unknown; authorized?: boolean; keyId?: string; idempotencyKey?: string | null } = {},
) =>
  POST({
    request: new Request("http://localhost", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(options.authorized === false ? {} : { "x-test-service": "valid" }),
        ...(options.idempotencyKey === null ? {} : { "idempotency-key": options.idempotencyKey ?? IDEMPOTENCY_KEY }),
      },
      body: JSON.stringify(options.payload ?? body),
    }),
    params: { keyId: options.keyId ?? KEY_ID },
  } as never)

describe("gateway integration key budget reservations", () => {
  beforeEach(() => {
    calls = []
    outcome = CREATED
  })

  it("refuses a caller without the gateway service credential", async () => {
    expect((await invoke({ authorized: false })).status).toBe(401)
    expect(calls).toHaveLength(0)
  })

  it("answers 404 for a key id that cannot exist and for an unknown key", async () => {
    expect((await invoke({ keyId: "not-a-key" })).status).toBe(404)
    expect(calls).toHaveLength(0)
    outcome = { allowed: false, reason: "invalid_integration_access_key" }
    const unknown = await invoke()
    expect(unknown.status).toBe(404)
    expect((await unknown.json()).error.code).toBe("not_found")
  })

  it("rejects an invalid body, a body request id and a missing or malformed Idempotency-Key", async () => {
    expect((await invoke({ payload: { ...body, estimatedInputTokens: -1 } })).status).toBe(400)
    expect((await invoke({ payload: { ...body, requestId: RESERVATION } })).status).toBe(400)
    expect((await invoke({ payload: { ...body, keyId: KEY_ID } })).status).toBe(400)
    expect((await invoke({ idempotencyKey: null })).status).toBe(400)
    expect((await invoke({ idempotencyKey: "bad key" })).status).toBe(400)
    expect(calls).toHaveLength(0)
  })

  it("reserves for the path key under the Idempotency-Key and answers 201, then 200 on a replay", async () => {
    const created = await invoke()
    expect(created.status).toBe(201)
    expect(await created.json()).toEqual({ data: { reservationId: RESERVATION, requiresOutputBound: false } })
    expect(calls[0]).toMatchObject({
      tenantId: TENANT,
      integrationAccessKeyId: KEY_ID,
      idempotencyKey: IDEMPOTENCY_KEY,
      provider: "openai",
    })
    outcome = { ...CREATED, idempotent: true }
    expect((await invoke()).status).toBe(200)
  })

  it("answers 409 for a reused key, 204 without a policy, 429 when exhausted and 422 without an estimate", async () => {
    outcome = { allowed: false, reason: "idempotency_key_reused" }
    expect((await invoke()).status).toBe(409)
    outcome = { allowed: true, noPolicy: true }
    expect((await invoke()).status).toBe(204)
    outcome = { allowed: false, reason: "budget_exceeded", policyId: "p" }
    const exceeded = await invoke()
    expect(exceeded.status).toBe(429)
    expect((await exceeded.json()).error.code).toBe("budget_exceeded")
    outcome = { allowed: false, reason: "insufficient_token_estimate" }
    const unestimated = await invoke()
    expect(unestimated.status).toBe(422)
    expect((await unestimated.json()).error.code).toBe("insufficient_estimate")
  })
})
