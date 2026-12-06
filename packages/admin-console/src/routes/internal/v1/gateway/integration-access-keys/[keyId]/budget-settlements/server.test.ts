import { beforeEach, describe, expect, it, mock } from "bun:test"
import { ApiError } from "#lib/server/api-utils.ts"

const TENANT = "a0000000-0000-4000-8000-000000000001"
const KEY_ID = "b0000000-0000-4000-8000-000000000001"
const RESERVATION = "c1000000-0000-4000-8000-000000000001"
let calls: Array<Record<string, unknown>> = []
let outcome: Record<string, unknown> = { settled: true, idempotent: false }

mock.module("#lib/server/gateway-auth.ts", () => ({
  requireGatewayService: (request: Request) => {
    if (request.headers.get("x-test-service") !== "valid") throw new ApiError(401, "Unauthorized")
  },
}))
mock.module("#lib/server/gateway-tenant.ts", () => ({ gatewayDeploymentTenantId: async () => TENANT }))
mock.module("#lib/server/gateway-budget-reservation.ts", () => ({
  settleGatewayBudget: async (input: Record<string, unknown>) => {
    calls.push(input)
    return outcome
  },
}))

const { POST } = await import("./+server")
const body = { reservationId: RESERVATION, inputTokens: 980, outputTokens: 410 }
const invoke = (options: { payload?: unknown; authorized?: boolean; keyId?: string } = {}) =>
  POST({
    request: new Request("http://localhost", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(options.authorized === false ? {} : { "x-test-service": "valid" }),
      },
      body: JSON.stringify(options.payload ?? body),
    }),
    params: { keyId: options.keyId ?? KEY_ID },
  } as never)

describe("gateway integration key budget settlements", () => {
  beforeEach(() => {
    calls = []
    outcome = { settled: true, idempotent: false }
  })

  it("refuses a caller without the gateway service credential", async () => {
    expect((await invoke({ authorized: false })).status).toBe(401)
    expect(calls).toHaveLength(0)
  })

  it("answers 404 for a key id that cannot exist and rejects an invalid body", async () => {
    expect((await invoke({ keyId: "../other" })).status).toBe(404)
    expect((await invoke({ payload: { ...body, inputTokens: -1 } })).status).toBe(400)
    expect((await invoke({ payload: { ...body, keyId: KEY_ID } })).status).toBe(400)
    expect(calls).toHaveLength(0)
  })

  it("settles for the path key and answers 200 with whether it was already applied", async () => {
    const settled = await invoke()
    expect(settled.status).toBe(200)
    expect(await settled.json()).toEqual({ data: { idempotent: false } })
    expect(calls[0]).toMatchObject({
      tenantId: TENANT,
      integrationAccessKeyId: KEY_ID,
      reservationId: RESERVATION,
      actualInputTokens: 980,
      actualOutputTokens: 410,
    })
  })

  it("answers 404 for a reservation of another key, 409 for a conflict and 422 for unknown usage", async () => {
    for (const [reason, status] of [
      ["reservation_not_found", 404],
      ["settlement_conflict", 409],
      ["actual_usage_unknown", 422],
    ] as const) {
      outcome = { settled: false, reason }
      const response = await invoke()
      expect(response.status).toBe(status)
      expect((await response.json()).error.code).toBe(reason)
    }
  })
})
