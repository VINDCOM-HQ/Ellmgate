import { describe, it, expect } from "bun:test"
import { buildModelPricing, flattenPolicyRules } from "./agent-utils"

describe("flattenPolicyRules", () => {
  it("preserves a literal-pattern rule unchanged", () => {
    const out = flattenPolicyRules([{ rules: [{ permission: "shell", pattern: "rm -rf *", action: "deny" }] }])
    expect(out).toEqual([{ permission: "shell", pattern: "rm -rf *", action: "deny" }])
  })

  it("defaults a missing pattern to '*' instead of leaving it undefined", () => {
    const out = flattenPolicyRules([{ rules: [{ permission: "shell", action: "allow" }] }])
    expect(out).toEqual([{ permission: "shell", pattern: "*", action: "allow" }])
  })

  it("preserves intent, pathPattern, urlPattern and envPattern on a Shell Intent Matcher rule", () => {
    const out = flattenPolicyRules([
      {
        rules: [
          {
            permission: "bash",
            intent: "delete",
            pathPattern: "secrets/**",
            action: "deny",
          },
        ],
      },
    ])
    expect(out).toEqual([
      {
        permission: "bash",
        pattern: "*",
        intent: "delete",
        pathPattern: "secrets/**",
        urlPattern: undefined,
        envPattern: undefined,
        action: "deny",
      },
    ])
  })

  it("preserves a network intent rule's urlPattern", () => {
    const out = flattenPolicyRules([
      {
        rules: [
          { permission: "webfetch", intent: "network", urlPattern: "https://internal.example/**", action: "deny" },
        ],
      },
    ])
    expect(out[0]).toMatchObject({ intent: "network", urlPattern: "https://internal.example/**", action: "deny" })
  })

  it("flattens rules across multiple policies in order", () => {
    const out = flattenPolicyRules([
      { rules: [{ permission: "shell", pattern: "*", action: "allow" }] },
      { rules: [{ permission: "edit", pattern: "*.env", action: "deny" }] },
    ])
    expect(out).toEqual([
      { permission: "shell", pattern: "*", action: "allow" },
      { permission: "edit", pattern: "*.env", action: "deny" },
    ])
  })

  it("skips a malformed rule (missing permission or action) rather than throwing", () => {
    const out = flattenPolicyRules([
      {
        rules: [
          { pattern: "*", action: "deny" },
          { permission: "shell" },
          { permission: "shell", pattern: "*", action: "allow" },
        ],
      },
    ])
    expect(out).toEqual([{ permission: "shell", pattern: "*", action: "allow" }])
  })

  it("treats a non-array rules field as no rules, not a crash", () => {
    const out = flattenPolicyRules([{ rules: null }, { rules: undefined }, { rules: "not-an-array" }])
    expect(out).toEqual([])
  })

  it("returns an empty array for an empty policy list", () => {
    expect(flattenPolicyRules([])).toEqual([])
  })
})

describe("buildModelPricing", () => {
  const row = (providerId: string, modelId: string, pricing: Record<string, number> | null) =>
    ({ providerId, modelId, pricing }) as unknown as Parameters<typeof buildModelPricing>[0][number]
  const catalogue = {
    anthropic: {
      id: "anthropic",
      name: "Anthropic",
      models: { "claude-x": { id: "claude-x", name: "Claude X", cost: { input: 3, output: 15, cache_read: 0.3 } } },
    },
  } as unknown as NonNullable<Parameters<typeof buildModelPricing>[1]>

  it("sends the catalogue rate for a model with no override", () => {
    expect(buildModelPricing([row("anthropic", "claude-x", null)], catalogue)).toEqual({
      "anthropic/claude-x": {
        inputPerMillion: 3,
        outputPerMillion: 15,
        cacheReadPerMillion: 0.3,
        cacheWritePerMillion: 3,
      },
    })
  })

  it("sends the override, filling its omitted cache rates from the catalogue", () => {
    expect(
      buildModelPricing([row("anthropic", "claude-x", { inputPerMillion: 1, outputPerMillion: 2 })], catalogue),
    ).toEqual({
      "anthropic/claude-x": {
        inputPerMillion: 1,
        outputPerMillion: 2,
        cacheReadPerMillion: 0.3,
        cacheWritePerMillion: 1,
      },
    })
  })

  it("falls back to the known embedding table and leaves an unpriced model out", () => {
    expect(
      buildModelPricing([row("openai", "text-embedding-3-small", null), row("openai", "gpt-unknown", null)], catalogue),
    ).toEqual({
      "openai/text-embedding-3-small": {
        inputPerMillion: 0.02,
        outputPerMillion: 0,
        cacheReadPerMillion: 0,
        cacheWritePerMillion: 0,
      },
    })
  })
})
