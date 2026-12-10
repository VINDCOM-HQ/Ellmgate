import { describe, expect, it } from "bun:test"
import {
  POLICY_CONTINUE_PROMPT,
  POLICY_RETRY_PROMPT,
  POLICY_UNNAMED_ACTION,
  policyActionLabel,
  policyChoicePrompt,
  policyHoldNotice,
  policyStopNotice,
  policyStopView,
} from "./policy-turn-notice"

describe("policyActionLabel", () => {
  it("names the kind of action from the refusal class", () => {
    expect(policyActionLabel("network_outbound")).toBe("network access")
    expect(policyActionLabel("read_only")).toBe("anything other than reading")
    expect(policyActionLabel("tool")).toBe("using this tool")
  })

  it("says an action when the class is missing or not one this app knows", () => {
    expect(policyActionLabel(null)).toBe(POLICY_UNNAMED_ACTION)
    expect(policyActionLabel("")).toBe(POLICY_UNNAMED_ACTION)
    expect(policyActionLabel("rule:deny-curl-evil.example")).toBe(POLICY_UNNAMED_ACTION)
    expect(policyActionLabel("toString")).toBe(POLICY_UNNAMED_ACTION)
  })
})

describe("policyStopNotice", () => {
  it("tells the person the agent stopped so they can review after an organisation block", () => {
    expect(policyStopNotice("policy_blocked", "network_outbound")).toBe(
      "Your organisation's policy blocked network access. The agent stopped so you can review.",
    )
    expect(policyStopNotice("policy_blocked", null)).toBe(
      "Your organisation's policy blocked an action. The agent stopped so you can review.",
    )
  })

  it("says the policy blocked the action again when the block limit ended the turn", () => {
    expect(policyStopNotice("policy_block_limit", "read_only")).toBe(
      "Your organisation's policy blocked anything other than reading again, so the agent stopped.",
    )
    expect(policyStopNotice("policy_block_limit", null)).toBe(
      "Your organisation's policy blocked an action again, so the agent stopped.",
    )
  })

  it("shows nothing for a turn that finished on its own", () => {
    for (const reason of ["stop", "length", "tool_calls", "content_filter"]) {
      expect(policyStopNotice(reason, null)).toBeNull()
      expect(policyStopNotice(reason, "tool")).toBeNull()
    }
  })

  it("never shows the class id, a rule or a pattern", () => {
    const notice = policyStopNotice("policy_blocked", "rule:deny-curl-evil.example") ?? ""
    expect(notice).not.toContain("rule")
    expect(notice).not.toContain("evil.example")
  })
})

describe("policy hold and choices", () => {
  const sessionHold = { class: "network_outbound", reason: "session_limit", acknowledgementRequired: true }

  it("says the chat is paused and how to go on, naming only the kind of action", () => {
    expect(policyHoldNotice("network_outbound")).toBe(
      "Your organisation's policy blocked network access several times in this chat, so the chat is paused. Choose how to go on before you send another message.",
    )
    expect(policyHoldNotice("rule:deny-curl-evil.example")).not.toContain("evil.example")
  })

  it("sends the same prompts as every other client", () => {
    expect(policyChoicePrompt("retry")).toBe("Try that again.")
    expect(policyChoicePrompt("continue")).toBe("Continue without that action.")
    expect(POLICY_RETRY_PROMPT).toBe("Try that again.")
    expect(POLICY_CONTINUE_PROMPT).toBe("Continue without that action.")
  })

  it("offers both choices after an organisation block ends the turn", () => {
    expect(policyStopView({ hold: null, finishReason: "policy_blocked", refusalClass: "tool" })).toEqual({
      title: null,
      text: "Your organisation's policy blocked using this tool. The agent stopped so you can review.",
      held: false,
      actions: true,
    })
  })

  it("shows the limit notice without choices when the per-turn limit ended the turn", () => {
    expect(policyStopView({ hold: null, finishReason: "policy_block_limit", refusalClass: null })?.actions).toBe(false)
  })

  it("puts the paused notice with choices first when the session is on hold", () => {
    expect(policyStopView({ hold: sessionHold, finishReason: "stop", refusalClass: null })).toEqual({
      title: "Paused by your organisation's policy",
      text: policyHoldNotice("network_outbound"),
      held: true,
      actions: true,
    })
    expect(policyStopView({ hold: sessionHold, finishReason: undefined, refusalClass: undefined })?.held).toBe(true)
  })

  it("shows nothing for a hold that needs no acknowledgement and a turn that finished on its own", () => {
    const ended = { class: "tool", reason: "policy_blocked", acknowledgementRequired: false }
    expect(policyStopView({ hold: ended, finishReason: undefined, refusalClass: undefined })).toBeNull()
    expect(policyStopView({ hold: null, finishReason: "stop", refusalClass: null })).toBeNull()
  })
})
