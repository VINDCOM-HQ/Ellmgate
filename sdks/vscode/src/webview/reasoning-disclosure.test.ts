import { afterAll, afterEach, beforeAll, describe, expect, it } from "bun:test"
import { GlobalRegistrator } from "@happy-dom/global-registrator"
import { h, render } from "preact"
import { act } from "preact/test-utils"
import { initialState, reduce, type ChatState } from "./store"
import type { Transcript } from "./message-view"

let transcript: typeof Transcript
beforeAll(async () => {
  GlobalRegistrator.register()
  transcript = (await import("./message-view")).Transcript
})
afterEach(() => render(null, document.body))
afterAll(() => GlobalRegistrator.unregister())

const sessionId = "session"
const messageId = "reply"
const reply = { id: messageId, role: "assistant", agent: "Custom reviewer", order: 1, sessionId }
const reasoning = { id: "r1", type: "reasoning", text: "<img src=x>", order: 1, messageId, sessionId }
const answer = { id: "a1", type: "text", text: " ", order: 2, messageId, sessionId }

function frame(state: ChatState, event: string, data: unknown): ChatState {
  return reduce(state, {
    kind: "host",
    message: { type: "engine.event.received", frame: { event, workspace: "/w", data } },
  } as never)
}

function show(state: ChatState) {
  act(() =>
    render(
      h(transcript, {
        messages: state.messages,
        streaming: state.streaming,
        liveReasoningMessageId: state.liveReasoningMessageId,
      }),
      document.body,
    ),
  )
  return document.querySelector<HTMLDetailsElement>(".eg-reasoning")
}

function start() {
  const state = reduce({ ...initialState, activeSessionId: sessionId }, { kind: "submit" })
  return frame(frame(state, "message.changed", { message: reply }), "message.block.changed", { block: reasoning })
}

describe("reasoning disclosure and turn identity", () => {
  it("streams as plain text, collapses on the first visible reply, and permits reopening", () => {
    let state = start()
    expect(show(state)?.open).toBe(true)
    expect(document.querySelector(".eg-reasoning-body img")).toBeNull()
    state = frame(state, "message.block.changed", { block: answer })
    expect(show(state)?.open).toBe(true)
    state = frame(state, "message.block.changed", { block: { ...answer, text: "Visible" } })
    expect(show(state)?.open).toBe(false)
    act(() => document.querySelector("summary")!.click())
    expect(show(state)?.open).toBe(true)
    state = frame(state, "session.turn.finished", { sessionId })
    expect(show(state)?.open).toBe(true)
  })

  it("respects a manual choice through deltas, completion and a composer persona change", () => {
    let state = start()
    const disclosure = show(state)!
    act(() => disclosure.querySelector("summary")!.click())
    state = frame(state, "message.block.changed", { block: { ...reasoning, text: "More" } })
    expect(show(state)?.open).toBe(false)
    act(() => disclosure.querySelector("summary")!.click())
    state = frame(state, "message.block.changed", { block: { ...answer, text: "Done" } })
    state = reduce(state, { kind: "selectAgent", agent: "Different reviewer" })
    expect(show(state)?.open).toBe(true)
    expect(document.querySelector(".eg-turn-author")?.textContent).toBe(reply.agent)
  })

  it("starts restored reasoning collapsed, leaves historical rows closed on a new send and uses a neutral fallback", () => {
    const snapshot = {
      type: "session.loaded",
      activeId: sessionId,
      messages: [
        { ...reply, agent: "Archived reviewer", blocks: [reasoning] },
        { ...reply, id: "legacy", agent: "", order: 2, blocks: [reasoning] },
        { ...reply, id: "build", agent: "build", order: 3, blocks: [] },
        { ...reply, id: "plan", agent: "plan", order: 4, blocks: [] },
        { ...reply, id: "custom", agent: "Plan", order: 5, blocks: [] },
      ],
    }
    const state = reduce(initialState, { kind: "host", message: snapshot } as never)
    expect(show(state)?.open).toBe(false)
    expect([...document.querySelectorAll(".eg-turn-author")].map((node) => node.textContent)).toEqual([
      "Archived reviewer",
      "Assistant",
      "Build Agent",
      "Plan Agent",
      "Plan",
    ])
    expect(show(reduce(state, { kind: "submit" }))?.open).toBe(false)
    expect([...document.querySelectorAll("details")].every((node) => !node.open)).toBe(true)
  })
})
