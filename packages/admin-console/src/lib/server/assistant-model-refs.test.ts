import { describe, expect, it } from "bun:test"
import { collectPersonaModelRefs } from "./assistant-model-refs"

const ref = (providerId: string, modelId: string) => ({ providerId, modelId })

describe("collectPersonaModelRefs", () => {
  it("returns only the fixed model for fixed strategy", () => {
    const refs = collectPersonaModelRefs({
      modelStrategy: "fixed",
      model: ref("openai", "gpt-4o"),
      routingRules: [{ model: ref("anthropic", "claude-sonnet") }],
    })
    expect(refs).toEqual([ref("openai", "gpt-4o")])
  })

  it("dedupes routed models and includes fallback", () => {
    const refs = collectPersonaModelRefs({
      modelStrategy: "routed",
      model: ref("openai", "gpt-4o-mini"),
      routingRules: [
        { model: ref("openai", "gpt-4o") },
        { model: ref("openai", "gpt-4o") },
        { model: ref("anthropic", "claude-sonnet") },
      ],
    })
    expect(refs).toEqual([ref("openai", "gpt-4o"), ref("anthropic", "claude-sonnet"), ref("openai", "gpt-4o-mini")])
  })

  it("collects nothing for an inherited or user-chosen model", () => {
    expect(collectPersonaModelRefs({ modelStrategy: "user_choice", model: null, routingRules: [] })).toEqual([])
  })
})
