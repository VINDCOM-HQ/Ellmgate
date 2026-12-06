import { describe, expect, it } from "bun:test"
import { ApiError } from "#lib/server/api-utils.ts"
import { integrationKeyIdOf, reservationReply, settlementReply } from "#lib/server/reservation-reply.ts"

const RESERVATION = "c0000000-0000-4000-8000-000000000001"

function refusal(run: () => unknown): ApiError {
  try {
    run()
  } catch (error) {
    if (error instanceof ApiError) return error
    throw error
  }
  throw new Error("expected a refusal")
}

describe("reservation replies", () => {
  it("answers a new reservation 201 and a replay 200 with the same body", async () => {
    const created = reservationReply("gateway.quota.reserve", {
      allowed: true,
      reservationId: RESERVATION,
      requiresOutputBound: true,
      idempotent: false,
    })
    expect(created.status).toBe(201)
    expect(created.headers.get("cache-control")).toBe("no-store")
    expect(await created.json()).toEqual({ data: { reservationId: RESERVATION, requiresOutputBound: true } })
    const replayed = reservationReply("gateway.quota.reserve", {
      allowed: true,
      reservationId: RESERVATION,
      requiresOutputBound: true,
      idempotent: true,
    })
    expect(replayed.status).toBe(200)
    expect(await replayed.json()).toEqual({ data: { reservationId: RESERVATION, requiresOutputBound: true } })
  })

  it("answers 204 with no body when no budget or quota policy applies", async () => {
    const response = reservationReply("gateway.integrationKeys.budgetReserve", { allowed: true, noPolicy: true })
    expect(response.status).toBe(204)
    expect(await response.text()).toBe("")
  })

  it("refuses an exhausted budget 429, a suspension 403 and a missing estimate 422", () => {
    const exceeded = refusal(() =>
      reservationReply("gateway.quota.reserve", { allowed: false, reason: "budget_exceeded" }),
    )
    expect([exceeded.status, exceeded.code]).toEqual([429, "budget_exceeded"])
    expect(exceeded.retryAfterSeconds).toBe(60)
    const suspended = refusal(() =>
      reservationReply("gateway.quota.reserve", { allowed: false, reason: "account_suspended" }),
    )
    expect([suspended.status, suspended.code]).toEqual([403, "account_suspended"])
    for (const reason of ["insufficient_token_estimate", "insufficient_cost_estimate"]) {
      const insufficient = refusal(() => reservationReply("gateway.quota.reserve", { allowed: false, reason }))
      expect([insufficient.status, insufficient.code]).toEqual([422, "insufficient_estimate"])
    }
  })

  it("refuses a reused key 409 and an unknown integration key 404", () => {
    const reused = refusal(() =>
      reservationReply("gateway.quota.reserve", { allowed: false, reason: "idempotency_key_reused" }),
    )
    expect([reused.status, reused.code]).toEqual([409, "idempotency_key_reused"])
    const unknown = refusal(() =>
      reservationReply("gateway.integrationKeys.budgetReserve", {
        allowed: false,
        reason: "invalid_integration_access_key",
      }),
    )
    expect([unknown.status, unknown.code]).toEqual([404, "not_found"])
  })

  it("never answers an unknown refusal as a success", () => {
    const unknown = refusal(() => reservationReply("gateway.quota.reserve", { allowed: false, reason: "surprise" }))
    expect(unknown.status).toBe(500)
  })
})

describe("integration key path ids", () => {
  it("accepts a key id and answers 404 for anything that cannot be one", () => {
    expect(integrationKeyIdOf(RESERVATION)).toBe(RESERVATION)
    for (const raw of [undefined, "", "not-a-key", "../x"]) {
      const error = refusal(() => integrationKeyIdOf(raw))
      expect([error.status, error.code]).toEqual([404, "not_found"])
    }
  })
})

describe("settlement replies", () => {
  it("answers a settlement 200 and says whether it was already applied", async () => {
    const first = settlementReply("gateway.quota.settle", { settled: true, idempotent: false })
    expect(first.status).toBe(200)
    expect(await first.json()).toEqual({ data: { idempotent: false } })
    const again = settlementReply("gateway.integrationKeys.budgetSettle", { settled: true, idempotent: true })
    expect(await again.json()).toEqual({ data: { idempotent: true } })
  })

  it("refuses a missing reservation 404, a conflict 409 and unknown usage 422", () => {
    for (const [reason, status] of [
      ["reservation_not_found", 404],
      ["settlement_conflict", 409],
      ["actual_usage_unknown", 422],
    ] as const) {
      const error = refusal(() => settlementReply("gateway.quota.settle", { settled: false, reason }))
      expect([error.status, error.code]).toEqual([status, reason])
    }
  })

  it("refuses malformed actual usage as invalid input", () => {
    const error = refusal(() =>
      settlementReply("gateway.integrationKeys.budgetSettle", { settled: false, reason: "invalid_actual_usage" }),
    )
    expect([error.status, error.code]).toEqual([400, "invalid_request"])
  })
})
