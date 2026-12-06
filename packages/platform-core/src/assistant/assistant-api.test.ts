import { describe, expect, it } from "bun:test"
import z from "zod"
import { numericTimestampFields } from "../testing/timestamp-contract"
import { AssistantApi } from "./assistant-api"

const SESSION = "44440000-0000-4000-8000-000000000004"
const TURN = "66660000-0000-4000-8000-000000000006"
const MESSAGE = "77770000-0000-4000-8000-000000000007"

describe("AssistantApi.Event", () => {
  it("lists every event type in the tagged union exactly once", () => {
    const tags = AssistantApi.Event.options.map((option) => option.shape.type.value).sort()
    expect([...AssistantApi.EVENT_TYPES].sort()).toEqual(tags)
  })

  it("names every event in the resource.sub.past_tense grammar", () => {
    for (const type of AssistantApi.EVENT_TYPES) {
      expect(type).toMatch(/^[a-z]+(\.[a-z_]+){1,2}$/)
      expect(type.split(".").at(-1)).toMatch(/ed$/)
    }
  })

  it("carries text deltas only, never the accumulated text", () => {
    const parsed = AssistantApi.Event.parse({
      type: "message.text.appended",
      sessionId: SESSION,
      messageId: MESSAGE,
      delta: "hel",
    })
    expect(parsed).toEqual({ type: "message.text.appended", sessionId: SESSION, messageId: MESSAGE, delta: "hel" })
    expect(
      AssistantApi.Event.safeParse({
        type: "message.text.appended",
        sessionId: SESSION,
        messageId: MESSAGE,
        delta: "hel",
        text: "hello",
      }).success,
    ).toBe(false)
  })

  it("refuses OpenCode-era casing and unknown fields", () => {
    expect(
      AssistantApi.Event.safeParse({ type: "session.turn.finished", sessionID: SESSION, turnId: TURN }).success,
    ).toBe(false)
    expect(
      AssistantApi.Event.safeParse({ type: "session.turn.finished", sessionId: SESSION, turnId: TURN }).success,
    ).toBe(true)
  })

  it("refuses an unknown event type", () => {
    expect(AssistantApi.Event.safeParse({ type: "session.status", sessionId: SESSION }).success).toBe(false)
  })

  it("marks the three turn outcomes as terminal", () => {
    expect([...AssistantApi.TERMINAL_EVENT_TYPES].sort()).toEqual([
      "session.turn.cancelled",
      "session.turn.failed",
      "session.turn.finished",
    ])
  })
})

describe("AssistantApi request bodies", () => {
  const context = { route: "/usage", breadcrumbs: ["Usage"] }

  it("accepts a turn with text, an optional model and the page context", () => {
    expect(
      AssistantApi.CreateTurnBody.safeParse({
        text: "hi",
        model: { providerId: "openai", modelId: "gpt-test" },
        context,
      }).success,
    ).toBe(true)
  })

  it("refuses blank text, OpenCode parts and providerID casing", () => {
    expect(AssistantApi.CreateTurnBody.safeParse({ text: "   ", context }).success).toBe(false)
    expect(AssistantApi.CreateTurnBody.safeParse({ parts: [{ type: "text", text: "hi" }], context }).success).toBe(
      false,
    )
    expect(
      AssistantApi.CreateTurnBody.safeParse({ text: "hi", model: { providerID: "openai", modelID: "x" }, context })
        .success,
    ).toBe(false)
  })

  it("refuses unknown context fields", () => {
    expect(AssistantApi.CreateTurnBody.safeParse({ text: "hi", context: { ...context, extra: 1 } }).success).toBe(false)
  })

  it("keeps the session body strict", () => {
    expect(AssistantApi.CreateSessionBody.safeParse({}).success).toBe(true)
    expect(AssistantApi.CreateSessionBody.safeParse({ title: "x".repeat(501) }).success).toBe(false)
    expect(AssistantApi.CreateSessionBody.safeParse({ projectID: "t" }).success).toBe(false)
  })

  it("takes an empty compaction body only", () => {
    expect(AssistantApi.CreateCompactionBody.safeParse({}).success).toBe(true)
    expect(AssistantApi.CreateCompactionBody.safeParse({ auto: true }).success).toBe(false)
  })
})

describe("AssistantApi.promptTokensOf", () => {
  it("counts input and cached prompt tokens", () => {
    expect(
      AssistantApi.promptTokensOf({
        inputTokens: 10,
        outputTokens: 99,
        reasoningTokens: 5,
        cacheReadTokens: 3,
        cacheWriteTokens: 2,
      }),
    ).toBe(15)
  })
})

describe("AssistantApi timestamps", () => {
  const session = {
    id: SESSION,
    title: "Draft",
    providerId: null,
    modelId: null,
    createdAt: "2026-11-17T01:30:00.000Z",
    updatedAt: "2026-11-17T01:31:00.000Z",
  }

  it("carries RFC 3339 UTC strings", () => {
    expect(AssistantApi.Session.parse(session)).toEqual(session)
  })

  it("refuses epoch milliseconds", () => {
    expect(AssistantApi.Session.safeParse({ ...session, createdAt: 1_794_101_400_000 }).success).toBe(false)
  })

  it("names no numeric timestamp in any event or resource", () => {
    const offenders = [AssistantApi.Session, AssistantApi.Message, AssistantApi.Event].flatMap((schema, index) =>
      numericTimestampFields(z.toJSONSchema(schema, { unrepresentable: "any" }), `schema${index}`),
    )
    expect(offenders).toEqual([])
  })
})
