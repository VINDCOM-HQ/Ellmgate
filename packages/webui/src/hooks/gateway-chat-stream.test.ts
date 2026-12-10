import { describe, expect, it } from "bun:test"
import { createRoot } from "solid-js"
import { createGatewayChatStream, type PolicyStopEvent } from "./gateway-chat-stream"

const WARNING = {
  type: "budget_warning",
  notice: { scope: "tenant", period: "monthly", limit: "cost", periodStart: "2026-11-01T00:00:00Z" },
} as const

function harness() {
  const notices: Array<string | null> = []
  const attachmentNotices: Array<string | null> = []
  const policyNotices: Array<string | null> = []
  const toolsNotices: Array<string | null> = []
  const policyStops: Array<PolicyStopEvent | null> = []
  const errors: string[] = []
  const stream = createRoot(() =>
    createGatewayChatStream({
      selectedSessionId: () => "s1",
      sending: () => true,
      subagentRunsScope: () => "scope",
      setDlpNotice: () => undefined,
      setCompactionNotice: () => undefined,
      setBudgetNotice: (notice) => notices.push(notice),
      setAttachmentNotice: (notice) => attachmentNotices.push(notice),
      setPolicyNotice: (notice) => policyNotices.push(notice),
      notePolicyStop: (stop) => policyStops.push(stop),
      setToolsNotice: (notice) => toolsNotices.push(notice),
      setLivePromptTokens: () => undefined,
    }),
  )
  const send = (event: Parameters<typeof stream.handleChatStreamEvent>[0]) =>
    stream.handleChatStreamEvent(event, "s1", (message) => errors.push(message))
  return { notices, attachmentNotices, policyNotices, policyStops, toolsNotices, errors, send, stream }
}

describe("createGatewayChatStream organisation policy stops", () => {
  it("shows a calm notice, not a failed turn, when an organisation block ends the turn", () => {
    const { policyNotices, errors, send, stream } = harness()
    stream.setStreamingAssistant({ sessionId: "s1", content: "", modelId: "m", providerId: "p" })
    send({ type: "delta", content: "Checking the docs first." })
    send({ type: "done", finishReason: "policy_blocked", refusalClass: "network_outbound" })
    expect(policyNotices).toEqual([
      "Your organisation's policy blocked network access. The agent stopped so you can review.",
    ])
    expect(stream.streamingAssistant()?.content).toBe("Checking the docs first.")
    expect(errors).toEqual([])
  })

  it("says the policy blocked the action again when the block limit ends the turn", () => {
    const { policyNotices, errors, send } = harness()
    send({ type: "done", finishReason: "policy_block_limit", refusalClass: null })
    expect(policyNotices).toEqual(["Your organisation's policy blocked an action again, so the agent stopped."])
    expect(errors).toEqual([])
  })

  it("reports the stop and the session hold to the hold state", () => {
    const { policyStops, send } = harness()
    const policyHold = {
      class: "tool",
      heldAt: "2026-12-09T10:15:00Z",
      reason: "session_limit",
      acknowledgementRequired: true,
    } as const
    send({ type: "done", finishReason: "policy_block_limit", refusalClass: "tool", policyHold })
    expect(policyStops).toEqual([
      { sessionId: "s1", finishReason: "policy_block_limit", refusalClass: "tool", policyHold },
    ])
    send({ type: "done", finishReason: "stop", refusalClass: null, policyHold: null })
    expect(policyStops).toHaveLength(1)
  })

  it("shows no policy notice when the turn finishes on its own", () => {
    const { policyNotices, send } = harness()
    send({ type: "done", finishReason: "stop", refusalClass: null })
    send({ type: "done", finishReason: "length" })
    expect(policyNotices).toEqual([])
  })
})

describe("createGatewayChatStream tools unavailable", () => {
  it("tells the person tools are unavailable for this reply without failing the turn", () => {
    const { toolsNotices, errors, send } = harness()
    send({ type: "toolsUnavailable" })
    expect(toolsNotices).toEqual([
      "Tools are unavailable for this reply because your organisation's tool settings could not be loaded. Try again shortly.",
    ])
    expect(errors).toEqual([])
  })

  it("clears the per-reply notices when the next turn starts", () => {
    const { policyNotices, toolsNotices, send, stream } = harness()
    send({ type: "toolsUnavailable" })
    send({ type: "done", finishReason: "policy_blocked", refusalClass: "tool" })
    stream.clearTurnNotices()
    expect(policyNotices.at(-1)).toBeNull()
    expect(toolsNotices.at(-1)).toBeNull()
  })
})

describe("createGatewayChatStream budget notices", () => {
  it("shows a soft budget notice once per budget and period without failing the turn", () => {
    const { notices, errors, send } = harness()
    send(WARNING)
    send({ ...WARNING, notice: { ...WARNING.notice, periodStart: "2026-11-01T00:00:00.000Z" } })
    expect(notices).toEqual([
      "Your organisation's monthly cost budget has been reached. Requests continue, but an admin has been alerted.",
    ])
    send({ ...WARNING, notice: { ...WARNING.notice, periodStart: "2026-12-01T00:00:00Z" } })
    expect(notices).toHaveLength(2)
    expect(errors).toEqual([])
  })

  it("ignores a notice it could not read", () => {
    const { notices, errors, send } = harness()
    send({ type: "notice_skipped" })
    expect(notices).toEqual([])
    expect(errors).toEqual([])
  })
})

describe("createGatewayChatStream attachment notices", () => {
  it("tells the user when earlier files were left out without failing the turn", () => {
    const { attachmentNotices, errors, send } = harness()
    send({ type: "attachmentsOmitted", count: 2 })
    expect(attachmentNotices).toHaveLength(1)
    expect(attachmentNotices[0]).toContain("2 files attached earlier in this chat were left out")
    expect(errors).toEqual([])
  })
})

const APPROVAL = {
  id: "0b0c7e5e-3f4a-4c4e-9d0e-7a1b2c3d4e5f",
  toolName: "lookup_find",
  serverName: "lookup",
  argumentsSummary: '{"q":"needle"}',
  sessionApproval: true,
  expiresAt: "2026-11-30T12:02:00Z",
} as const

const requested = (id: string = APPROVAL.id) => ({ type: "approval_requested", ...APPROVAL, id }) as const

describe("createGatewayChatStream tool approvals", () => {
  it("keeps a requested approval with its session until it is resolved", () => {
    const { send, stream, errors } = harness()
    send(requested())
    send(requested())
    expect(stream.pendingApprovals()).toEqual([{ ...APPROVAL, sessionId: "s1" }])
    expect(stream.activityStatusLabel()).toBe("Waiting for your approval…")
    send({ type: "approval_resolved", id: APPROVAL.id, outcome: "allowed_once" })
    expect(stream.pendingApprovals()).toEqual([])
    expect(stream.activityStatusLabel()).toBe("Thinking…")
    expect(errors).toEqual([])
  })

  it("removes only the resolved approval and lets the person dismiss one", () => {
    const { send, stream } = harness()
    send(requested("a1"))
    send(requested("a2"))
    send(requested("a3"))
    send({ type: "approval_resolved", id: "a2", outcome: "timed_out" })
    expect(stream.pendingApprovals().map((a) => a.id)).toEqual(["a1", "a3"])
    stream.dismissApproval("a1")
    expect(stream.pendingApprovals().map((a) => a.id)).toEqual(["a3"])
  })

  it("clears pending approvals when the turn finishes, fails or is stopped", () => {
    const { send, stream } = harness()
    send(requested())
    send({ type: "done", finishReason: "stop" })
    expect(stream.pendingApprovals()).toEqual([])

    send(requested())
    send({ type: "error", message: "failed" })
    expect(stream.pendingApprovals()).toEqual([])

    send(requested())
    stream.abortStreaming()
    expect(stream.pendingApprovals()).toEqual([])

    send(requested())
    stream.finishStreamingTurn()
    expect(stream.pendingApprovals()).toEqual([])
  })
})
