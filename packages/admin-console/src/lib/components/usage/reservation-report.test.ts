import { describe, expect, it } from "bun:test"
import { reservationHealthOf, reservationSourceLabel } from "./reservation-report"

const summary = {
  heldCount: 2,
  settledCount: 1,
  heldTokens: 100,
  heldCostMicroCents: 200,
  unpricedHeldCount: 1,
  oldestHeldAt: "2026-11-17T01:30:00.000Z",
}

describe("reservationHealthOf", () => {
  it("reads the bounded report into the two rows the page shows", () => {
    expect(reservationHealthOf({ data: { ordinary: summary, integration: { ...summary, heldCount: 0 } } })).toEqual([
      { kind: "ordinary", ...summary },
      { kind: "integration", ...summary, heldCount: 0 },
    ])
  })

  it("treats any other shape as unavailable", () => {
    expect(reservationHealthOf({ data: [summary] })).toBeNull()
    expect(reservationHealthOf({ data: { ordinary: summary } })).toBeNull()
    expect(reservationHealthOf(null)).toBeNull()
  })
})

describe("reservationSourceLabel", () => {
  it("names each reservation source in plain words", () => {
    expect(reservationSourceLabel("ordinary")).toBe("Token limits")
    expect(reservationSourceLabel("integration")).toBe("Gateway budgets")
    expect(reservationSourceLabel("other")).toBe("other")
  })
})
