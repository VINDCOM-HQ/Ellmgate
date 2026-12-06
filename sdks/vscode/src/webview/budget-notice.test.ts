import { describe, expect, it } from "bun:test"
import { parseEventData } from "../panel/engine-events"
import { reduce, initialState, type ChatState } from "./store"
import budgetWarnedFrame from "../../../../packages/sdk/contract/v1/fixtures/EventFrame.session.budget.warned.json"

function received(state: ChatState, frame: unknown): ChatState {
  const parsed = parseEventData(JSON.stringify(frame))
  if (!parsed) throw new Error("the recorded frame must parse")
  return reduce(state, { kind: "host", message: { type: "engine.event.received", frame: parsed } })
}

describe("soft budget notice", () => {
  it("shows the recorded budget warning as a notice once per budget and period", () => {
    const shown = received(initialState, budgetWarnedFrame)
    expect(shown.notice).toBe(
      "Your department's monthly cost budget has been reached. Requests continue, but an admin has been alerted.",
    )
    expect(shown.error).toBeUndefined()
    const dismissed = { ...shown, notice: undefined }
    expect(received(dismissed, budgetWarnedFrame).notice).toBeUndefined()
    const nextPeriod = {
      ...budgetWarnedFrame,
      data: { ...budgetWarnedFrame.data, periodStart: "2026-12-01T00:00:00.000Z" },
    }
    expect(received(dismissed, nextPeriod).notice).toContain("monthly cost budget")
  })

  it("does not stop a running turn", () => {
    const streaming = { ...initialState, streaming: true }
    expect(received(streaming, budgetWarnedFrame).streaming).toBe(true)
  })
})
