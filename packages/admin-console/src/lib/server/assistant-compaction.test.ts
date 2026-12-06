import { APICallError, RetryError } from "ai"
import { describe, expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { ContextPolicy } from "@vindcom/platform-core/schemas/context-policy"
import { AssistantApi } from "@vindcom/platform-core/assistant/assistant-api"
import { toAssistantContextPolicy } from "./assistant-memory-config"
import { MemoryConfig } from "@vindcom/platform-core/schemas/memory-config"
import {
  assistantFailureCode,
  buildConversationMessages,
  compactionThresholdRatio,
  currentPromptTokens,
  isContextOverflowError,
  lastAssistantPromptTokens,
  preflightOverflowMessage,
  collectSessionHistory,
  estimateTokenCount,
  filterMessagesForCompactionInput,
  findLastValidCompactionBoundary,
  hasValidSummaryText,
  shouldCompact,
  usableContextTokens,
} from "./assistant-compaction"

describe("assistant-compaction", () => {
  it("shouldCompact respects autoCompaction and threshold", () => {
    expect(
      shouldCompact({
        promptTokens: 90000,
        contextLimit: 128000,
        outputLimit: 8192,
        autoCompaction: false,
      }),
    ).toBe(false)

    expect(
      shouldCompact({
        promptTokens: 90000,
        contextLimit: 128000,
        outputLimit: 8192,
        autoCompaction: true,
        thresholdPercent: 85,
      }),
    ).toBe(false)

    expect(
      shouldCompact({
        promptTokens: 110000,
        contextLimit: 128000,
        outputLimit: 8192,
        autoCompaction: true,
        thresholdPercent: 85,
      }),
    ).toBe(true)
  })

  it("finds valid compaction boundary only with summary text and compaction part", () => {
    const rows = [
      {
        id: "boundary-u",
        role: "user",
        sortKey: "001",
        summary: false,
        parentMessageId: null,
        mode: null,
        finishReason: null,
        tokensInput: 0,
        tokensCacheRead: 0,
        tokensCacheWrite: 0,
      },
      {
        id: "summary-a",
        role: "assistant",
        sortKey: "002",
        summary: true,
        parentMessageId: "boundary-u",
        mode: "compaction",
        finishReason: "stop",
        tokensInput: 0,
        tokensCacheRead: 0,
        tokensCacheWrite: 0,
      },
    ]
    const partsByMessage = new Map([
      [
        "boundary-u",
        [
          { id: "p1", type: "text", content: "Hi", metadata: null },
          { id: "p2", type: "compaction", content: null, metadata: { auto: true } },
        ],
      ],
      ["summary-a", [{ id: "sp1", type: "text", content: "## Compaction Summary\n\nGoal", metadata: null }]],
    ])
    const history = collectSessionHistory(rows, partsByMessage)
    const boundary = findLastValidCompactionBoundary(history)
    expect(boundary?.summaryMessageId).toBe("summary-a")
    expect(boundary?.parentUserMessageId).toBe("boundary-u")
  })

  it("rejects empty summary as boundary", () => {
    const rows = [
      {
        id: "u1",
        role: "user",
        sortKey: "001",
        summary: false,
        parentMessageId: null,
        mode: null,
        finishReason: null,
        tokensInput: 0,
        tokensCacheRead: 0,
        tokensCacheWrite: 0,
      },
      {
        id: "s1",
        role: "assistant",
        sortKey: "002",
        summary: true,
        parentMessageId: "u1",
        mode: "compaction",
        finishReason: "stop",
        tokensInput: 0,
        tokensCacheRead: 0,
        tokensCacheWrite: 0,
      },
    ]
    const partsByMessage = new Map([
      ["u1", [{ id: "p2", type: "compaction", content: null, metadata: { auto: true } }]],
      ["s1", [{ id: "sp1", type: "text", content: "   ", metadata: null }]],
    ])
    expect(findLastValidCompactionBoundary(collectSessionHistory(rows, partsByMessage))).toBeNull()
  })

  it("buildConversationMessages uses summary plus tail after boundary user", () => {
    const rows = [
      {
        id: "old-u",
        role: "user",
        sortKey: "001",
        summary: false,
        parentMessageId: null,
        mode: null,
        finishReason: null,
        tokensInput: 0,
        tokensCacheRead: 0,
        tokensCacheWrite: 0,
      },
      {
        id: "boundary-u",
        role: "user",
        sortKey: "003",
        summary: false,
        parentMessageId: null,
        mode: null,
        finishReason: null,
        tokensInput: 0,
        tokensCacheRead: 0,
        tokensCacheWrite: 0,
      },
      {
        id: "summary-a",
        role: "assistant",
        sortKey: "004",
        summary: true,
        parentMessageId: "boundary-u",
        mode: "compaction",
        finishReason: "stop",
        tokensInput: 0,
        tokensCacheRead: 0,
        tokensCacheWrite: 0,
      },
      {
        id: "new-u",
        role: "user",
        sortKey: "005",
        summary: false,
        parentMessageId: null,
        mode: null,
        finishReason: null,
        tokensInput: 0,
        tokensCacheRead: 0,
        tokensCacheWrite: 0,
      },
    ]
    const partsByMessage = new Map([
      ["old-u", [{ id: "p", type: "text", content: "Old", metadata: null }]],
      [
        "boundary-u",
        [
          { id: "p", type: "text", content: "Boundary", metadata: null },
          { id: "c", type: "compaction", content: null, metadata: { auto: true } },
        ],
      ],
      ["summary-a", [{ id: "sp", type: "text", content: "## Compaction Summary\n\nGoal", metadata: null }]],
      ["new-u", [{ id: "p", type: "text", content: "New question", metadata: null }]],
    ])
    const conversation = buildConversationMessages(collectSessionHistory(rows, partsByMessage))
    expect(conversation).toHaveLength(2)
    expect(conversation[0]?.role).toBe("assistant")
    expect(conversation[0]?.content).toContain("Compaction Summary")
    expect(conversation[1]?.content).toBe("New question")
  })

  it("filterMessagesForCompactionInput excludes current parent user", () => {
    const rows = [
      {
        id: "u1",
        role: "user",
        sortKey: "001",
        summary: false,
        parentMessageId: null,
        mode: null,
        finishReason: null,
        tokensInput: 0,
        tokensCacheRead: 0,
        tokensCacheWrite: 0,
      },
      {
        id: "u2",
        role: "user",
        sortKey: "002",
        summary: false,
        parentMessageId: null,
        mode: null,
        finishReason: null,
        tokensInput: 0,
        tokensCacheRead: 0,
        tokensCacheWrite: 0,
      },
    ]
    const partsByMessage = new Map([
      ["u1", [{ id: "p", type: "text", content: "Earlier", metadata: null }]],
      ["u2", [{ id: "p", type: "text", content: "Current", metadata: null }]],
    ])
    const history = collectSessionHistory(rows, partsByMessage)
    const input = filterMessagesForCompactionInput(history, "u2", null)
    expect(input).toHaveLength(1)
    expect(input[0]?.id).toBe("u1")
  })

  it("estimateTokenCount uses char heuristic", () => {
    expect(estimateTokenCount([{ role: "user", content: "abcd" }])).toBeGreaterThan(0)
  })

  it("usableContextTokens reserves output headroom", () => {
    expect(usableContextTokens(128000, 8192)).toBe(128000 - 8192)
  })

  it("hasValidSummaryText requires non-whitespace", () => {
    expect(hasValidSummaryText("## Compaction Summary\n\ncontent")).toBe(true)
    expect(hasValidSummaryText("  ")).toBe(false)
  })
})

type FixtureCase = {
  name: string
  runtime: string
  context: number
  input?: number
  output: number
  promptTokens: number
  thresholdPercent: number | null
  expected: boolean
}

const FIXTURE_PATH = join(import.meta.dir, "../../../../platform-core/src/schemas/context-policy-fixtures.json")
const fixtures = JSON.parse(readFileSync(FIXTURE_PATH, "utf8")) as {
  messages: { overflow: string; overflowAutoOff: string; compacted: string }
  cases: FixtureCase[]
}
const assistantCases = fixtures.cases.filter((testCase) => testCase.runtime === "assistant")

describe("assistant compaction against the shared context policy fixture", () => {
  it("has assistant cases to check", () => {
    expect(assistantCases.length).toBeGreaterThan(3)
  })

  it.each(assistantCases.map((testCase) => [testCase.name, testCase] as const))("%s", (_name, testCase) => {
    expect(
      shouldCompact({
        promptTokens: testCase.promptTokens,
        contextLimit: testCase.context,
        outputLimit: testCase.output,
        autoCompaction: true,
        thresholdPercent: testCase.thresholdPercent,
      }),
    ).toBe(testCase.expected)
  })

  it("never compacts automatically when the policy turns it off", () => {
    for (const testCase of assistantCases) {
      expect(
        shouldCompact({
          promptTokens: testCase.promptTokens,
          contextLimit: testCase.context,
          outputLimit: testCase.output,
          autoCompaction: false,
          thresholdPercent: testCase.thresholdPercent,
        }),
      ).toBe(false)
    }
  })

  it("uses the fixture's user-facing wording", () => {
    expect(ContextPolicy.overflowMessage(false)).toBe(fixtures.messages.overflow)
    expect(ContextPolicy.overflowMessage(true)).toBe(fixtures.messages.overflowAutoOff)
    expect(ContextPolicy.COMPACTED_NOTICE).toBe(fixtures.messages.compacted)
  })
})

describe("assistant compaction threshold", () => {
  it("uses 85 percent when the policy leaves it blank", () => {
    expect(compactionThresholdRatio(null)).toBe(0.85)
    expect(compactionThresholdRatio(undefined)).toBe(0.85)
  })

  it("uses the policy percentage when set", () => {
    expect(compactionThresholdRatio(60)).toBe(0.6)
  })
})

describe("assistant pre-flight overflow check", () => {
  const limits = { contextLimit: 128_000, outputLimit: 8_192 }

  it("returns the clear message when the conversation no longer fits and auto-compaction is off", () => {
    expect(preflightOverflowMessage({ autoCompaction: false, promptTokens: 119_809, ...limits })).toBe(
      fixtures.messages.overflowAutoOff,
    )
  })

  it("lets the request through while it still fits", () => {
    expect(preflightOverflowMessage({ autoCompaction: false, promptTokens: 119_808, ...limits })).toBeNull()
  })

  it("leaves an oversized conversation to automatic compaction when it is on", () => {
    expect(preflightOverflowMessage({ autoCompaction: true, promptTokens: 500_000, ...limits })).toBeNull()
  })

  it("does not guess when the model's window is unknown", () => {
    expect(
      preflightOverflowMessage({ autoCompaction: false, promptTokens: 1, contextLimit: 0, outputLimit: 0 }),
    ).toBeNull()
  })
})

describe("assistant prompt size after a manual compaction", () => {
  const limits = { contextLimit: 128_000, outputLimit: 8_192 }
  const row = (overrides: Partial<Parameters<typeof collectSessionHistory>[0][number]>) => ({
    id: "",
    role: "user",
    sortKey: "",
    summary: false,
    parentMessageId: null,
    mode: null,
    finishReason: null,
    tokensInput: 0,
    tokensCacheRead: 0,
    tokensCacheWrite: 0,
    ...overrides,
  })
  const textPart = (content: string) => [{ id: `p-${content.length}`, type: "text", content, metadata: null }]
  const compactedHistory = () =>
    collectSessionHistory(
      [
        row({ id: "u1", sortKey: "001" }),
        row({ id: "a1", role: "assistant", sortKey: "002", finishReason: "stop", tokensInput: 125_000 }),
        row({ id: "c1", sortKey: "003" }),
        row({
          id: "s1",
          role: "assistant",
          sortKey: "004",
          summary: true,
          parentMessageId: "c1",
          mode: "compaction",
          finishReason: "stop",
          tokensInput: 125_500,
        }),
      ],
      new Map([
        ["u1", textPart("A very long earlier question")],
        ["a1", textPart("A very long earlier answer")],
        ["c1", [{ id: "pc", type: "compaction", content: null, metadata: null }]],
        ["s1", textPart("## Compaction Summary\n\nThe user asked about budgets.")],
      ]),
    )

  it("does not reuse a reply's prompt size from before the summary", () => {
    expect(lastAssistantPromptTokens(compactedHistory())).toBe(0)
  })

  it("estimates from the summary and the kept tail instead", () => {
    const tokens = currentPromptTokens(compactedHistory())
    expect(tokens).toBeGreaterThan(0)
    expect(tokens).toBeLessThan(1_000)
  })

  it("lets the next message through with auto-compaction off", () => {
    const promptTokens =
      currentPromptTokens(compactedHistory()) + estimateTokenCount([{ role: "user", content: "What next?" }])
    expect(preflightOverflowMessage({ autoCompaction: false, promptTokens, ...limits })).toBeNull()
  })

  it("uses a reply's real prompt size once one arrives after the summary", () => {
    const history = collectSessionHistory(
      [
        ...compactedHistory().map(({ parts: _parts, ...rest }) => rest),
        row({ id: "u2", sortKey: "005" }),
        row({ id: "a2", role: "assistant", sortKey: "006", finishReason: "stop", tokensInput: 2_400 }),
      ],
      new Map(compactedHistory().map((message) => [message.id, message.parts])),
    )
    expect(currentPromptTokens(history)).toBe(2_400)
  })

  it("still refuses a conversation that is genuinely too long with auto-compaction off", () => {
    const history = collectSessionHistory(
      [row({ id: "u1", sortKey: "001" }), row({ id: "a1", role: "assistant", sortKey: "002", tokensInput: 125_000 })],
      new Map([["u1", textPart("Question")]]),
    )
    expect(
      preflightOverflowMessage({ autoCompaction: false, promptTokens: currentPromptTokens(history), ...limits }),
    ).toBe(fixtures.messages.overflowAutoOff)
  })
})

describe("assistant gateway overflow mapping", () => {
  const gatewayBody = JSON.stringify({
    error: { code: "context_length_exceeded", type: "invalid_request_error", message: "too long" },
  })

  function apiCallError(responseBody: string | undefined, data?: unknown) {
    return new APICallError({
      message: "Bad Request",
      url: "https://gateway.example.test/v1/chat/completions",
      requestBodyValues: {},
      statusCode: 400,
      responseBody,
      data,
    })
  }

  it.each([
    ["a streamed OpenAI error object", { code: "context_length_exceeded", message: "too long" }],
    ["an API call error body", apiCallError(gatewayBody)],
    ["parsed API call error data", apiCallError(undefined, { error: { code: "context_length_exceeded" } })],
    [
      "a retry wrapper",
      new RetryError({ message: "failed", reason: "maxRetriesExceeded", errors: [apiCallError(gatewayBody)] }),
    ],
    ["an error caused by the call", new Error("stream failed", { cause: apiCallError(gatewayBody) })],
  ])("recognises %s", (_label, error) => {
    expect(isContextOverflowError(error)).toBe(true)
  })

  it.each([
    ["a rate limit", { code: "rate_limit_exceeded", message: "slow down" }],
    ["a plain error", new Error("Internal server error")],
    ["the code only in message text", new Error("context_length_exceeded")],
    ["the code only inside a non-envelope body", apiCallError("upstream said context_length_exceeded")],
    ["nothing", undefined],
  ])("ignores %s", (_label, error) => {
    expect(isContextOverflowError(error)).toBe(false)
  })

  it("maps the gateway's overflow to a closed code that names the policy when auto is off", () => {
    expect(assistantFailureCode({ code: "context_length_exceeded" }, true)).toBe("context_length_exceeded")
    expect(assistantFailureCode({ code: "context_length_exceeded" }, false)).toBe(
      "context_length_exceeded_auto_compaction_off",
    )
    expect(assistantFailureCode(new Error("boom"), true)).toBe("assistant_request_failed")
    expect(AssistantApi.failureText("context_length_exceeded")).toBe(fixtures.messages.overflow)
    expect(AssistantApi.failureText("context_length_exceeded_auto_compaction_off")).toBe(
      fixtures.messages.overflowAutoOff,
    )
  })

  it("stops at a cyclic or very deep error chain", () => {
    const cyclic = new Error("loop")
    Object.assign(cyclic, { cause: cyclic })
    expect(isContextOverflowError(cyclic)).toBe(false)
  })
})

describe("assistant memory extraction gate", () => {
  it("extracts memories only when personalisation and auto-extraction are both on", () => {
    const cases: Array<[boolean, boolean, boolean]> = [
      [false, true, false],
      [true, false, false],
      [false, false, false],
      [true, true, true],
    ]
    for (const [personalisationEnabled, autoExtractMemories, expected] of cases) {
      expect(
        toAssistantContextPolicy({ ...MemoryConfig.DEFAULTS, personalisationEnabled, autoExtractMemories })
          .extractMemories,
      ).toBe(expected)
    }
  })

  it("carries the threshold and compaction model from the policy", () => {
    const policy = toAssistantContextPolicy({
      ...MemoryConfig.DEFAULTS,
      autoCompaction: false,
      compactionThresholdPercent: 70,
      compactionModel: { providerId: "anthropic", modelId: "claude-haiku-4-5" },
    })
    expect(policy).toEqual({
      autoCompaction: false,
      compactionThresholdPercent: 70,
      compactionModel: { providerId: "anthropic", modelId: "claude-haiku-4-5" },
      extractMemories: false,
    })
  })
})
