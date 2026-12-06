import { describe, expect, test } from "bun:test"
import {
  defaultAgentOf,
  effortVariants,
  firstOffered,
  requestedAgentName,
  nextVariant,
  providerCandidates,
  stepThrough,
} from "./selection"

describe("stepThrough", () => {
  test("wraps in both directions", () => {
    expect(stepThrough(["a", "b", "c"], -1, -1)).toBe("c")
    expect(stepThrough(["a", "b", "c"], 2, 1)).toBe("a")
    expect(stepThrough(["a", "b", "c"], 0, -1)).toBe("c")
    expect(stepThrough(["a", "b"], -1, 1)).toBe("a")
    expect(stepThrough([], 0, 1)).toBeUndefined()
  })
})

describe("engine default agent", () => {
  const agents = [{ name: "build" }, { name: "plan", isDefault: true }, { name: "review" }]

  test("takes the agent the engine marks as the default for this app, else the first", () => {
    expect(defaultAgentOf(agents)?.name).toBe("plan")
    expect(defaultAgentOf([{ name: "build" }, { name: "plan" }])?.name).toBe("build")
    expect(defaultAgentOf([])).toBeUndefined()
  })

  test("a chosen agent the engine no longer offers falls back to the engine default", () => {
    const offered = [{ name: "build" }, { name: "review", isDefault: true }]
    expect(requestedAgentName(offered, "plan")).toBeUndefined()
    expect(defaultAgentOf(offered)?.name).toBe("review")
  })

  test("requests no agent unless the user chose one other than the engine default", () => {
    expect(requestedAgentName(agents, undefined)).toBeUndefined()
    expect(requestedAgentName(agents, "plan")).toBeUndefined()
    expect(requestedAgentName(agents, "review")).toBe("review")
    expect(requestedAgentName(agents, "ghost")).toBeUndefined()
  })
})

describe("model candidates", () => {
  test("firstOffered skips empty and rejected entries", () => {
    const pick = firstOffered(
      [undefined, { providerId: "a", modelId: "x" }, { providerId: "b", modelId: "y" }],
      (key) => key.providerId === "b",
    )
    expect(pick).toEqual({ providerId: "b", modelId: "y" })
  })

  test("providerCandidates lists the default then the first model per provider", () => {
    const list = providerCandidates([
      { id: "p1", models: [{ id: "m1" }, { id: "m2" }], defaultModelId: "m2" },
      { id: "p2", models: [] },
    ])
    expect(list).toEqual([
      { providerId: "p1", modelId: "m2" },
      { providerId: "p1", modelId: "m1" },
      undefined,
      undefined,
    ])
  })
})

describe("effortVariants", () => {
  test("adds auto and keeps everything without a policy", () => {
    expect(effortVariants(["low", "high", "custom"], undefined)).toEqual(["auto", "low", "high", "custom"])
  })

  test("caps at the policy ceiling and keeps unknown variants", () => {
    expect(
      effortVariants(["minimal", "medium", "xhigh", "custom"], {
        maxEffort: "medium",
        defaultEffort: "auto",
        allowAuto: false,
      }),
    ).toEqual(["minimal", "medium", "custom"])
  })

  test("returns nothing for no variants", () => {
    expect(effortVariants([], undefined)).toEqual([])
    expect(effortVariants([], { maxEffort: "max", defaultEffort: "auto", allowAuto: true })).toEqual([])
  })
})

describe("nextVariant", () => {
  test("starts at the first, advances and resets after the last", () => {
    expect(nextVariant([], undefined)).toEqual({ change: false })
    expect(nextVariant(["a", "b"], undefined)).toEqual({ change: true, value: "a" })
    expect(nextVariant(["a", "b"], "a")).toEqual({ change: true, value: "b" })
    expect(nextVariant(["a", "b"], "b")).toEqual({ change: true, value: undefined })
    expect(nextVariant(["a", "b"], "zzz")).toEqual({ change: true, value: undefined })
  })
})
