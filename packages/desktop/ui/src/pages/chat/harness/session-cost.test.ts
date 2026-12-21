import { describe, expect, test } from "bun:test"
import type { SessionUsage } from "@ellmgate-ai/sdk"
import { costView, formatUsd } from "./session-cost"

const tokens = { inputTokens: 10, outputTokens: 5, reasoningTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 }

const usage = (own: number, subtree: number, byPersona: [string, number][]): SessionUsage => ({
  own: { costUsd: own, tokens },
  subtree: { costUsd: subtree, tokens },
  byPersona: byPersona.map(([persona, costUsd]) => ({ persona, costUsd, tokens })),
})

describe("formatUsd", () => {
  test("shows dollars and cents", () => {
    expect(formatUsd(1.234)).toBe("$1.23")
    expect(formatUsd(0)).toBe("$0.00")
  })

  test("shows a tiny spend as under a cent rather than nothing", () => {
    expect(formatUsd(0.0004)).toBe("<$0.01")
  })

  test("treats a value the engine could not count as zero", () => {
    expect(formatUsd(Number.NaN)).toBe("$0.00")
    expect(formatUsd(-1)).toBe("$0.00")
  })
})

describe("costView", () => {
  test("shows the session's own cost and the whole tree's", () => {
    expect(costView(usage(0.1, 0.42, []))).toMatchObject({ own: "$0.10", total: "$0.42", withSubAgents: true })
  })

  test("leaves the total out when no sub-agent spent anything", () => {
    expect(costView(usage(0.1, 0.1, []))?.withSubAgents).toBe(false)
  })

  test("lists personas by cost, highest first, with clean names", () => {
    const view = costView(usage(0.1, 0.5, [["build", 0.1], ["code‮-review", 0.4]]))
    expect(view?.personas).toEqual([
      { persona: "code-review", cost: "$0.40" },
      { persona: "build", cost: "$0.10" },
    ])
  })

  test("shows nothing before the engine has recorded usage", () => {
    expect(costView(undefined)).toBeUndefined()
  })
})
