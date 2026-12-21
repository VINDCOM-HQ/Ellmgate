import { describe, expect, it } from "bun:test"
import { PersonaActivityView } from "./persona-activity-view"

const ZERO = {
  inputTokens: 0,
  outputTokens: 0,
  reasoningTokens: 0,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  costMicroCents: 0,
  requestCount: 0,
}

describe("PersonaActivityView", () => {
  it("writes a spend line with cost and requests, and a quiet dash when there is none", () => {
    expect(PersonaActivityView.spend({ ...ZERO, costMicroCents: 170_000_000, requestCount: 3 })).toEqual({
      cost: "$1.70",
      requests: "3 requests",
    })
    expect(PersonaActivityView.spend({ ...ZERO, costMicroCents: 1_000_000, requestCount: 1 }).requests).toBe("1 request")
    expect(PersonaActivityView.spend(undefined)).toBeNull()
    expect(PersonaActivityView.spend(ZERO)).toBeNull()
  })

  it("says how much of all spend in the period carries no persona", () => {
    expect(PersonaActivityView.coverageLine({ ...ZERO, costMicroCents: 300 }, { ...ZERO, costMicroCents: 400 })).toBe(
      "75% of all spend in this period carries no persona: usage recorded before clients reported one, or from a client that sends none.",
    )
    expect(PersonaActivityView.coverageLine(ZERO, { ...ZERO, costMicroCents: 400 })).toBeNull()
    expect(PersonaActivityView.coverageLine({ ...ZERO, costMicroCents: 5 }, { ...ZERO, costMicroCents: 5 })).toBe(
      "100% of all spend in this period carries no persona: usage recorded before clients reported one, or from a client that sends none.",
    )
  })

  it("describes a trigger result in plain words with the machine codes kept", () => {
    const refused = PersonaActivityView.triggerRow({
      id: "1",
      at: "2026-12-18T10:00:00.000Z",
      outcome: "refused",
      subject: { event: "before_finish", action: "run_script", name: "lint" },
      code: "digest_mismatch",
      actor: "dev@example.test",
    })
    expect(refused).toEqual({
      when: "Before the agent says it is done",
      what: "Run a check script",
      name: "lint",
      outcome: "Refused",
      tone: "red",
      code: "digest_mismatch",
      reason: "The script did not match its signed fingerprint",
    })
    const fired = PersonaActivityView.triggerRow({
      id: "2",
      at: "2026-12-18T10:00:00.000Z",
      outcome: "fired",
      subject: { event: "subagent_finished", action: "delegate_check", name: "code-review" },
      code: "failed",
      actor: "dev@example.test",
    })
    expect(fired).toMatchObject({ outcome: "Ran", tone: "amber", reason: "The check failed" })
    const passed = PersonaActivityView.triggerRow({
      id: "3",
      at: "2026-12-18T10:00:00.000Z",
      outcome: "fired",
      subject: { event: "file_changed", action: "remind", name: "reminder" },
      code: null,
      actor: "dev@example.test",
    })
    expect(passed).toMatchObject({ outcome: "Ran", tone: "green", code: null, reason: null })
  })
})
