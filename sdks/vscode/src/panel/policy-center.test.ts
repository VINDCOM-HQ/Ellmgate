import { describe, expect, it } from "bun:test"
import heldSession from "../../../../packages/sdk/contract/v1/fixtures/AgentSession.policy-hold.json"
import processList from "../../../../packages/sdk/contract/v1/fixtures/BackgroundProcessList.one.json"
import policyBlockedFrame from "../../../../packages/sdk/contract/v1/fixtures/EventFrame.session.policy_blocked.json"
import turnFinishedFrame from "../../../../packages/sdk/contract/v1/fixtures/EventFrame.session.turn.finished.json"
import effectiveSettings from "../../../../packages/sdk/contract/v1/fixtures/EffectiveSettings.managed.json"
import elevatedHold from "../../../../packages/sdk/contract/v1/fixtures/PolicyHold.elevated-execution.json"
import { zAgentSession, zBackgroundProcessList } from "@ellmgate-ai/sdk/engine-zod"
import type { BackgroundProcess, ExecutionStatus, PolicyHold } from "./agent-bridge"
import { EngineRefusalError } from "./engine-v1"
import { parseEventData } from "./engine-events"
import {
  PolicyCenter,
  POLICY_CONTINUE_PROMPT,
  POLICY_RETRY_PROMPT,
  POLICY_UPDATE_TEXT,
  type PolicyBridge,
} from "./policy-center"
import { parseHostMessage, type HostToWebviewMessage } from "./protocol"

const SESSION_ID = "sn_01jcz8k3m5n6p7q8r9s0t00001"
const recordedHold = (): PolicyHold => {
  const hold = zAgentSession.parse(heldSession).policyHold
  if (!hold) throw new Error("the recorded session has no hold")
  return hold
}
const recordedProcesses = (): BackgroundProcess[] => zBackgroundProcessList.parse(processList).data

type Calls = {
  acknowledged: string[]
  stopped: string[]
  prompts: { text: string; agent?: string }[]
  executionReads: number
}

const elevatedRefused: ExecutionStatus = { elevated: true, kinds: ["administrators"], effective: "refuse" }

function fakeBridge(
  options: {
    acknowledge?: () => Promise<void>
    submit?: () => Promise<void>
    execution?: () => Promise<ExecutionStatus | null>
  } = {},
) {
  const calls: Calls = { acknowledged: [], stopped: [], prompts: [], executionReads: 0 }
  const bridge: PolicyBridge = {
    sessionId: SESSION_ID,
    policyHold: async () => recordedHold(),
    executionStatus: async () => {
      calls.executionReads += 1
      return options.execution ? options.execution() : effectiveSettings.execution
    },
    acknowledgePolicyHold: async (sessionId) => {
      calls.acknowledged.push(sessionId)
      await options.acknowledge?.()
    },
    listBackgroundProcesses: async () => recordedProcesses(),
    stopBackgroundProcess: async (_sessionId, processId) => void calls.stopped.push(processId),
    submitPrompt: async (text, _context, agent) => {
      calls.prompts.push({ text, agent })
      await options.submit?.()
    },
  }
  return { bridge, calls }
}

function center(bridge: PolicyBridge) {
  const posted: HostToWebviewMessage[] = []
  const failures: string[] = []
  const policy = new PolicyCenter({
    bridge: () => bridge,
    post: (message) => posted.push(message),
    failed: () => failures.push("failed"),
  })
  return { policy, posted, failures }
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 10))

describe("PolicyCenter", () => {
  it("posts the session's hold, background processes and execution status, and every message passes the protocol", async () => {
    const { bridge } = fakeBridge()
    const { policy, posted } = center(bridge)
    await policy.refresh()
    expect(posted.map((message) => message.type).sort()).toEqual([
      "background_processes.changed",
      "execution.changed",
      "policy.hold.changed",
    ])
    for (const message of posted) expect(parseHostMessage(message)).toBeDefined()
    const hold = posted.find((message) => message.type === "policy.hold.changed")
    expect(hold?.type === "policy.hold.changed" ? hold.hold?.reason : undefined).toBe("session_limit")
  })

  it("posts the engine's execution status, and null when it cannot be read", async () => {
    const elevated = center(fakeBridge({ execution: async () => elevatedRefused }).bridge)
    await elevated.policy.refreshExecution()
    expect(elevated.posted).toEqual([{ type: "execution.changed", execution: elevatedRefused }])
    const unreadable = center(fakeBridge({ execution: async () => Promise.reject(new Error("down")) }).bridge)
    await unreadable.policy.refreshExecution()
    expect(unreadable.posted).toEqual([{ type: "execution.changed", execution: null }])
    for (const message of [...elevated.posted, ...unreadable.posted]) expect(parseHostMessage(message)).toBeDefined()
  })

  it("Continue without it on a hold acknowledges it, clears it, then sends the continue prompt", async () => {
    const { bridge, calls } = fakeBridge()
    const { policy, posted } = center(bridge)
    await policy.choose("continue", true, "build")
    expect(calls.acknowledged).toEqual([SESSION_ID])
    expect(posted).toEqual([{ type: "policy.hold.changed", sessionId: SESSION_ID, hold: null }])
    expect(calls.prompts).toEqual([{ text: "Continue without that action.", agent: "build" }])
  })

  it("Retry on a hold acknowledges it, then sends the retry prompt, never the earlier message", async () => {
    const { bridge, calls } = fakeBridge()
    const { policy } = center(bridge)
    await policy.choose("retry", true, "build")
    expect(calls.acknowledged).toEqual([SESSION_ID])
    expect(calls.prompts).toEqual([{ text: "Try that again.", agent: "build" }])
    expect(POLICY_RETRY_PROMPT).toBe("Try that again.")
    expect(POLICY_CONTINUE_PROMPT).toBe("Continue without that action.")
  })

  it("after a stopped turn with no hold, each choice only sends its prompt", async () => {
    const { bridge, calls } = fakeBridge()
    const { policy, posted } = center(bridge)
    await policy.choose("retry", false)
    await policy.choose("continue", false)
    expect(calls.acknowledged).toEqual([])
    expect(posted).toEqual([])
    expect(calls.prompts.map((prompt) => prompt.text)).toEqual(["Try that again.", "Continue without that action."])
  })

  it("keeps the hold, sends nothing and says the chat could not be resumed when the acknowledgement is refused", async () => {
    const { bridge, calls } = fakeBridge({ acknowledge: async () => Promise.reject(new Error("refused")) })
    const { policy, posted, failures } = center(bridge)
    await policy.choose("retry", true)
    expect(calls.prompts).toEqual([])
    expect(failures).toEqual([])
    expect(posted).toEqual([{ type: "panel.operation.failed", code: "policy_hold_acknowledge_failed" }])
  })

  it("turns a policy_hold refusal into a fresh hold and engine_update_required into the update state", async () => {
    const { bridge } = fakeBridge()
    const { policy, posted } = center(bridge)
    expect(policy.onRefusal(new EngineRefusalError(409, "policy_hold", "x"))).toBe(true)
    expect(policy.onRefusal(new EngineRefusalError(409, "engine_update_required", "x"))).toBe(true)
    expect(policy.onRefusal(new EngineRefusalError(409, "model_not_available", "x"))).toBe(false)
    expect(policy.onRefusal(new Error("x"))).toBe(false)
    await settle()
    expect(posted.map((message) => message.type)).toEqual(["engine.update_required", "policy.hold.changed"])
    expect(POLICY_UPDATE_TEXT).toBe(
      "Your organisation's policy needs a newer version of Ellmgate. Ask your IT team to update it.",
    )
  })

  it("lists background processes again when a turn of the session ends or the policy stops it", async () => {
    const { bridge } = fakeBridge()
    const { policy, posted } = center(bridge)
    for (const raw of [turnFinishedFrame, policyBlockedFrame]) {
      const frame = parseEventData(JSON.stringify(raw))
      if (!frame) throw new Error("the recorded frame did not parse")
      policy.onFrame(frame)
    }
    const other = parseEventData(
      JSON.stringify({
        ...turnFinishedFrame,
        data: { ...turnFinishedFrame.data, sessionId: "sn_01jcz8k3m5n6p7q8r9s0t00099" },
      }),
    )
    if (other) policy.onFrame(other)
    await settle()
    expect(posted.filter((message) => message.type === "background_processes.changed")).toHaveLength(2)
  })

  it("reads the execution status once when the elevated floor ends a turn, and not for other blocks", async () => {
    const { bridge, calls } = fakeBridge()
    const { policy } = center(bridge)
    const blocked = (hold: unknown) => {
      const frame = parseEventData(
        JSON.stringify({ ...policyBlockedFrame, data: { ...policyBlockedFrame.data, sessionId: SESSION_ID, hold } }),
      )
      if (!frame) throw new Error("the recorded frame did not parse")
      return frame
    }
    policy.onFrame(blocked(policyBlockedFrame.data.hold))
    await settle()
    expect(calls.executionReads).toBe(0)
    policy.onFrame(blocked(elevatedHold))
    await settle()
    expect(calls.executionReads).toBe(1)
  })

  it("stops a process and lists again", async () => {
    const { bridge, calls } = fakeBridge()
    const { policy, posted, failures } = center(bridge)
    await policy.stopProcess("bp_3f9a1c2d4e5b6a70")
    expect(calls.stopped).toEqual(["bp_3f9a1c2d4e5b6a70"])
    expect(posted.map((message) => message.type)).toEqual(["background_processes.changed"])
    expect(failures).toEqual([])
  })
})
