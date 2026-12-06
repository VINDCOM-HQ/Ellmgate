import { describe, expect, it } from "bun:test"
import { conservativeCostMicroCents } from "./gateway-budget-reservation"

describe("gateway budget reservation cost estimate", () => {
  it("uses configured USD-per-million rates and rounds upward conservatively", () => {
    expect(conservativeCostMicroCents({ inputPerMillion: 0.000001, outputPerMillion: 0.000001 }, 1, 1)).toBe(1)
    expect(conservativeCostMicroCents({ inputPerMillion: 3, outputPerMillion: 15 }, 1_000, 200)).toBe(600_000)
  })

  it("refuses to invent an estimate when pricing or either token estimate is unavailable", () => {
    expect(conservativeCostMicroCents(null, 100, 100)).toBeNull()
    expect(conservativeCostMicroCents({ inputPerMillion: 3, outputPerMillion: 15 }, null, 100)).toBeNull()
    expect(conservativeCostMicroCents({ inputPerMillion: 3, outputPerMillion: 15 }, 100, null)).toBeNull()
    expect(conservativeCostMicroCents({ inputPerMillion: -1, outputPerMillion: 15 }, 100, 100)).toBeNull()
    expect(conservativeCostMicroCents({ inputPerMillion: 3, outputPerMillion: 15 }, -1, 100)).toBeNull()
    expect(
      conservativeCostMicroCents({ inputPerMillion: 3, outputPerMillion: 15 }, Number.MAX_SAFE_INTEGER, 100),
    ).toBeNull()
  })

  it("reserves input-like tokens at the highest configured cache or input rate", () => {
    expect(
      conservativeCostMicroCents(
        { inputPerMillion: 1, outputPerMillion: 2, cacheReadPerMillion: 0.5, cacheWritePerMillion: 4 },
        1_000,
        1_000,
      ),
    ).toBe(600_000)
  })
})
