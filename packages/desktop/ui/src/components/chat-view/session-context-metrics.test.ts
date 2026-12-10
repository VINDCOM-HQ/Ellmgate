import { describe, expect, test } from "bun:test"
import { type SessionMessage, timestampOf } from "@ellmgate-ai/sdk"
import { getSessionContextMetrics } from "./session-context-metrics"

const assistant = (
  id: string,
  tokens: { input: number; output: number; reasoning: number; read: number; write: number },
  cost: number,
  providerId = "openai",
  modelId = "gpt-4.1",
  created = 1,
) => {
  return {
    id,
    role: "assistant",
    providerId,
    modelId,
    cost,
    usage: {
      inputTokens: tokens.input,
      outputTokens: tokens.output,
      reasoningTokens: tokens.reasoning,
      cacheReadTokens: tokens.read,
      cacheWriteTokens: tokens.write,
    },
    createdAt: timestampOf(created),
  } as unknown as SessionMessage
}

const user = (id: string) => {
  return {
    id,
    role: "user",
    cost: 0,
    createdAt: timestampOf(1),
  } as unknown as SessionMessage
}

describe("getSessionContextMetrics", () => {
  test("computes totals and usage from latest assistant with tokens", () => {
    const messages = [
      user("u1"),
      assistant("a1", { input: 0, output: 0, reasoning: 0, read: 0, write: 0 }, 0.5),
      assistant("a2", { input: 300, output: 100, reasoning: 50, read: 25, write: 25 }, 1.25),
    ]
    const providers = [
      {
        id: "openai",
        name: "OpenAI",
        models: [{ id: "gpt-4.1", name: "GPT-4.1", limits: { contextTokens: 1000 } }],
      },
    ]

    const metrics = getSessionContextMetrics(messages, providers)

    expect(metrics.totalCost).toBe(1.75)
    expect(metrics.context?.message.id).toBe("a2")
    expect(metrics.context?.total).toBe(350)
    expect(metrics.context?.usage).toBe(35)
    expect(metrics.context?.providerLabel).toBe("OpenAI")
    expect(metrics.context?.modelLabel).toBe("GPT-4.1")
  })

  test("preserves fallback labels and null usage when model metadata is missing", () => {
    const messages = [assistant("a1", { input: 40, output: 10, reasoning: 0, read: 0, write: 0 }, 0.1, "p-1", "m-1")]
    const providers = [{ id: "p-1", models: [] }]

    const metrics = getSessionContextMetrics(messages, providers)

    expect(metrics.context?.providerLabel).toBe("p-1")
    expect(metrics.context?.modelLabel).toBe("m-1")
    expect(metrics.context?.limit).toBeUndefined()
    expect(metrics.context?.usage).toBeNull()
  })

  test("picks the message with the greatest real timestamp, not the last array entry", () => {
    const messages = [
      user("u1"),
      assistant(
        "newer-but-earlier-in-array",
        { input: 100, output: 10, reasoning: 0, read: 0, write: 0 },
        0.5,
        "openai",
        "gpt-4.1",
        2_000_000,
      ),
      assistant(
        "older-but-later-in-array",
        { input: 900, output: 10, reasoning: 0, read: 0, write: 0 },
        1.0,
        "openai",
        "gpt-4.1",
        1_000_000,
      ),
    ]
    const providers = [
      {
        id: "openai",
        name: "OpenAI",
        models: [{ id: "gpt-4.1", name: "GPT-4.1", limits: { contextTokens: 1000 } }],
      },
    ]

    const metrics = getSessionContextMetrics(messages, providers)

    expect(metrics.context?.message.id).toBe("newer-but-earlier-in-array")
    expect(metrics.context?.total).toBe(100)
  })

  test("reflects usage that a store updates inside the same message array", () => {
    const pending = assistant("a1", { input: 0, output: 0, reasoning: 0, read: 0, write: 0 }, 0)
    const finished = assistant("a1", { input: 300, output: 5, reasoning: 0, read: 0, write: 0 }, 0)
    const messages = [user("u1"), pending]
    const providers = [{ id: "openai", models: [{ id: "gpt-4.1", limits: { contextTokens: 1000 } }] }]

    expect(getSessionContextMetrics(messages, providers).context).toBeUndefined()
    messages.splice(1, 1, finished)
    expect(getSessionContextMetrics(messages, providers).context?.total).toBe(300)
    expect(getSessionContextMetrics(messages, providers).context?.usage).toBe(30)
  })
})
