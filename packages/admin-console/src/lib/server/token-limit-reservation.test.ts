import { describe, expect, it } from "bun:test"
import { reservationExceedsLimit, validateReservationEstimate } from "./token-limit-reservation"

describe("ordinary quota reservation bounds", () => {
  it("rejects unbounded, negative and unsafe estimates", () => {
    for (const input of [null, -1, Number.MAX_SAFE_INTEGER, Infinity]) {
      expect(validateReservationEstimate(input, 1)).toBeNull()
    }
    expect(validateReservationEstimate(100, 20)).toBe(120)
  })

  it("counts in-flight reservations before authorising another request", () => {
    expect(
      reservationExceedsLimit(
        { maxTokens: 100, maxCostMicroCents: null, limitType: "tokens" },
        { tokens: 80, costMicroCents: 0, unpricedRequests: 0 },
        21,
        null,
      ),
    ).toBe(true)
    expect(
      reservationExceedsLimit(
        { maxTokens: 100, maxCostMicroCents: null, limitType: "tokens" },
        { tokens: 80, costMicroCents: 0, unpricedRequests: 0 },
        20,
        null,
      ),
    ).toBe(false)
  })

  it("never treats unknown monetary usage as free", () => {
    const limit = { maxTokens: null, maxCostMicroCents: 100, limitType: "cost" }
    expect(reservationExceedsLimit(limit, { tokens: 0, costMicroCents: 0, unpricedRequests: 1 }, 1, 1)).toBe(true)
    expect(reservationExceedsLimit(limit, { tokens: 0, costMicroCents: 0, unpricedRequests: 0 }, 1, null)).toBe(true)
    expect(reservationExceedsLimit(limit, { tokens: 0, costMicroCents: 0, unpricedRequests: 0 }, 1, 0)).toBe(false)
  })
})
