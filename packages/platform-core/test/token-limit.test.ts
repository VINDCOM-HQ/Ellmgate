import { describe, expect, test } from "bun:test"
import { TokenLimit } from "../src/schemas/token-limit"

function managed(overrides: Partial<TokenLimit.Managed>): TokenLimit.Managed {
  return {
    limitType: "tokens",
    period: "daily",
    currentTokens: 0,
    currentCostMicroCents: 0,
    periodStart: "2026-10-06T00:00:00.000Z",
    periodEnd: "2026-10-07T00:00:00.000Z",
    ...overrides,
  }
}

describe("TokenLimit.countedTokens", () => {
  test("counts input plus output only, because input includes cache reads and output includes reasoning", () => {
    expect(TokenLimit.countedTokens({ inputTokens: 1000, outputTokens: 250 })).toBe(1250)
  })

  test("ignores negative values", () => {
    expect(TokenLimit.countedTokens({ inputTokens: -5, outputTokens: 10 })).toBe(10)
    expect(TokenLimit.countedTokens({ inputTokens: 5, outputTokens: 10, cacheWriteTokens: -3 })).toBe(15)
  })

  test("counts cache writes once, because provider input excludes cache creation", () => {
    expect(TokenLimit.countedTokens({ inputTokens: 800, outputTokens: 300, cacheWriteTokens: 10 })).toBe(1110)
  })
})

describe("TokenLimit.periodBounds", () => {
  test("daily bounds are the UTC day", () => {
    const bounds = TokenLimit.periodBounds("daily", new Date("2026-10-06T23:59:00.000Z"))
    expect(bounds).toEqual({ periodStart: "2026-10-06T00:00:00.000Z", periodEnd: "2026-10-07T00:00:00.000Z" })
  })

  test("monthly bounds roll the year", () => {
    const bounds = TokenLimit.periodBounds("monthly", new Date("2026-12-15T10:00:00.000Z"))
    expect(bounds).toEqual({ periodStart: "2026-12-01T00:00:00.000Z", periodEnd: "2027-01-01T00:00:00.000Z" })
  })
})

describe("TokenLimit.isActiveAt", () => {
  const now = new Date("2026-10-06T12:00:00.000Z")

  test("disabled limits are inactive", () => {
    expect(TokenLimit.isActiveAt({ enabled: false, startsAt: "2026-01-01T00:00:00.000Z" }, now)).toBe(false)
  })

  test("future start dates are inactive", () => {
    expect(TokenLimit.isActiveAt({ enabled: true, startsAt: "2026-10-07T00:00:00.000Z" }, now)).toBe(false)
  })

  test("past end dates are inactive", () => {
    expect(
      TokenLimit.isActiveAt(
        { enabled: true, startsAt: "2026-01-01T00:00:00.000Z", endsAt: "2026-10-06T11:59:59.000Z" },
        now,
      ),
    ).toBe(false)
  })

  test("open-ended limits that started are active", () => {
    expect(TokenLimit.isActiveAt({ enabled: true, startsAt: new Date("2026-01-01"), endsAt: null }, now)).toBe(true)
  })
})

describe("TokenLimit.exceededKind", () => {
  test("tokens limit reports tokens", () => {
    expect(TokenLimit.exceededKind(managed({ maxTokens: 10, currentTokens: 10 }))).toBe("tokens")
  })

  test("cost limit reports cost", () => {
    expect(
      TokenLimit.exceededKind(managed({ limitType: "cost", maxCostMicroCents: 5, currentCostMicroCents: 6 })),
    ).toBe("cost")
  })

  test("both limit reports whichever bound was hit", () => {
    const limit = managed({
      limitType: "both",
      maxTokens: 100,
      currentTokens: 1,
      maxCostMicroCents: 5,
      currentCostMicroCents: 5,
    })
    expect(TokenLimit.exceededKind(limit)).toBe("cost")
    expect(TokenLimit.isExceeded(limit)).toBe(true)
  })

  test("tokens limit ignores cost overrun", () => {
    expect(
      TokenLimit.exceededKind(
        managed({ maxTokens: 100, currentTokens: 1, maxCostMicroCents: 1, currentCostMicroCents: 9 }),
      ),
    ).toBeNull()
  })
})
