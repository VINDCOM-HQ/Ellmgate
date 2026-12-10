import { describe, expect, it } from "bun:test"
import { createRoot, createSignal } from "solid-js"
import type { GatewaySession } from "@/api/gateway-client"
import { createGatewayPolicyHold } from "./gateway-policy-hold"
import { POLICY_HOLD_ACKNOWLEDGE_FAILED, POLICY_HOLD_SEND_BLOCKED } from "@/utils/policy-turn-notice"

const HELD = {
  class: "network_outbound",
  heldAt: "2026-12-09T10:15:00Z",
  reason: "session_limit",
  acknowledgementRequired: true,
} as const

function session(id: string, policyHold: GatewaySession["policyHold"]): GatewaySession {
  return {
    id,
    title: "Vendor research",
    tags: [],
    modelId: null,
    providerId: null,
    activeLeafId: null,
    archivedAt: null,
    folderId: null,
    createdAt: "2026-12-09T10:00:00Z",
    updatedAt: "2026-12-09T10:15:00Z",
    policyHold,
  }
}

function harness(options: { sessions?: GatewaySession[]; acknowledgeFails?: boolean } = {}) {
  const acknowledged: string[] = []
  const errors: Array<string | null> = []
  let refetches = 0
  return createRoot(() => {
    const [sessions, setSessions] = createSignal<readonly GatewaySession[]>(options.sessions ?? [])
    const [selected, setSelected] = createSignal<string | null>("s1")
    const hold = createGatewayPolicyHold({
      acknowledge: async (sessionId) => {
        acknowledged.push(sessionId)
        if (options.acknowledgeFails) throw new Error("offline")
      },
      rawSessions: sessions,
      selectedSessionId: selected,
      refetchSessions: async () => {
        refetches += 1
      },
      setFlowError: (message) => errors.push(message),
    })
    return { hold, acknowledged, errors, setSessions, setSelected, refetches: () => refetches }
  })
}

describe("createGatewayPolicyHold", () => {
  it("reads the hold from the session list after a reload", () => {
    const { hold } = harness({ sessions: [session("s1", HELD)] })
    expect(hold.policyHeld()).toBe(true)
    expect(hold.policyStop()?.held).toBe(true)
    expect(hold.policyStop()?.actions).toBe(true)
  })

  it("holds the chat as soon as the finished turn reports the hold", () => {
    const { hold } = harness({ sessions: [session("s1", null)] })
    expect(hold.policyHeld()).toBe(false)
    hold.notePolicyStop({
      sessionId: "s1",
      finishReason: "policy_block_limit",
      refusalClass: "network_outbound",
      policyHold: HELD,
    })
    expect(hold.policyHeld()).toBe(true)
    expect(hold.policyStop()?.text).toContain("so the chat is paused")
  })

  it("offers both choices after an organisation block ends the turn without a hold", () => {
    const { hold } = harness({ sessions: [session("s1", null)] })
    hold.notePolicyStop({ sessionId: "s1", finishReason: "policy_blocked", refusalClass: "tool", policyHold: null })
    expect(hold.policyStop()).toEqual({
      title: null,
      text: "Your organisation's policy blocked using this tool. The agent stopped so you can review.",
      held: false,
      actions: true,
    })
    expect(hold.refuseSendWhileHeld("s1")).toBe(false)
  })

  it("shows a stop only in the chat it happened in", () => {
    const { hold, setSelected } = harness({ sessions: [session("s1", null), session("s2", null)] })
    hold.notePolicyStop({ sessionId: "s1", finishReason: "policy_blocked", refusalClass: "tool", policyHold: null })
    setSelected("s2")
    expect(hold.policyStop()).toBeNull()
  })

  it("refuses to send while acknowledgement is required and says why", () => {
    const { hold, errors } = harness({ sessions: [session("s1", HELD)] })
    expect(hold.refuseSendWhileHeld("s1")).toBe(true)
    expect(errors).toEqual([POLICY_HOLD_SEND_BLOCKED])
  })

  it("acknowledges the hold before going on and then lets the person send", async () => {
    const { hold, acknowledged, refetches } = harness({ sessions: [session("s1", HELD)] })
    expect(await hold.acknowledgeIfHeld("s1")).toBe(true)
    expect(acknowledged).toEqual(["s1"])
    expect(hold.policyHeld()).toBe(false)
    expect(hold.refuseSendWhileHeld("s1")).toBe(false)
    expect(refetches()).toBe(1)
  })

  it("does not call the gateway when nothing needs acknowledging", async () => {
    const { hold, acknowledged } = harness({ sessions: [session("s1", null)] })
    expect(await hold.acknowledgeIfHeld("s1")).toBe(true)
    expect(acknowledged).toEqual([])
  })

  it("keeps the chat paused and says so when the acknowledgement fails", async () => {
    const { hold, errors } = harness({ sessions: [session("s1", HELD)], acknowledgeFails: true })
    expect(await hold.acknowledgeIfHeld("s1")).toBe(false)
    expect(hold.policyHeld()).toBe(true)
    expect(errors.at(-1)).toBe(POLICY_HOLD_ACKNOWLEDGE_FAILED)
  })

  it("trusts the reloaded session list over an earlier turn event", () => {
    const { hold, setSessions } = harness({ sessions: [session("s1", null)] })
    hold.notePolicyStop({
      sessionId: "s1",
      finishReason: "policy_block_limit",
      refusalClass: "tool",
      policyHold: HELD,
    })
    setSessions([session("s1", null)])
    hold.sessionsReloaded()
    expect(hold.policyHeld()).toBe(false)
  })
})
