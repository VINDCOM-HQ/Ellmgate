import { describe, expect, it } from "bun:test"
import type { ThreadAssistantMessage } from "@/types/chat-thread"
import type { ChatProvider } from "@vindcom/platform-core/gateway-api/schemas.gen"
import {
  getSessionContextMetrics,
  resolveEffectiveModelSelection,
  resolveModelContextLimit,
} from "./session-context-metrics"

const sampleProviderData = (): ChatProvider[] => [
  {
    id: "openai",
    name: "OpenAI",
    models: {
      "gpt-test": {
        id: "gpt-test",
        name: "GPT Test",
        limit: { context: 128000, output: 8192 },
      },
    },
    defaultModelId: "gpt-test",
    authType: "api_key",
    userConnected: null,
  },
]

describe("resolveEffectiveModelSelection", () => {
  it("falls back to the first provider default when selection is unset", () => {
    const effective = resolveEffectiveModelSelection(sampleProviderData(), null)
    expect(effective).toEqual({ providerId: "openai", modelId: "gpt-test" })
  })
})

describe("resolveModelContextLimit", () => {
  it("falls back to 128k when model exists without limit metadata", () => {
    const [provider] = sampleProviderData()
    const data = [
      {
        ...provider!,
        models: { "gpt-test": { ...provider!.models["gpt-test"]!, limit: { context: 0, output: 0 } } },
      },
    ]
    expect(resolveModelContextLimit(data, "openai", "gpt-test")).toBe(128_000)
  })
})

describe("getSessionContextMetrics", () => {
  it("uses last non-summary assistant prompt tokens", () => {
    const summary: ThreadAssistantMessage = {
      id: "a1",
      sessionId: "s",
      role: "assistant",
      time: { created: 1 },
      parentId: "",
      modelId: "m",
      providerId: "p",
      tokens: { input: 90000, output: 100, cache: { read: 0, write: 0 } },
    }
    const real: ThreadAssistantMessage = {
      ...summary,
      id: "a2",
      tokens: { input: 32000, output: 500, cache: { read: 0, write: 0 } },
    }
    const parts = new Map([
      ["a1", [{ type: "text", text: "## Compaction Summary\n\n### Session goal\n- test" }]],
      ["a2", [{ type: "text", text: "Here is the answer." }]],
    ])
    const metrics = getSessionContextMetrics([summary, real], parts, 128000)
    expect(metrics.promptTokens).toBe(32000)
    expect(metrics.usagePercent).toBe(25)
  })
})
