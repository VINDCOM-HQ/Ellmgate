import { afterEach, describe, expect, test } from "bun:test"
import {
  connectEngine,
  type AgentSession,
  type ExecutionStatus,
  type PolicyHold,
  type PromptMessage,
} from "@ellmgate-ai/sdk"
import { zAgentSession } from "@ellmgate-ai/sdk/engine-zod"
import { createFakeEngine, recordedExchange, type FakeEngine } from "@ellmgate-ai/sdk/testing"
import { createGlobalEmitter } from "@solid-primitives/event-bus"
import { createRoot, createSignal } from "solid-js"
import type { FramesByName } from "@/context/engine/directory-client"
import { createPolicySignals } from "@/context/policy/policy-signals"
import { createPolicyHold } from "./use-policy-hold"
import { createBackgroundProcesses } from "./use-background-processes"

const WORKSPACE = "/home/dev/projects/atlas"
const SESSION_ID = "sn_01jcz8k3m5n6p7q8r9s0t00001"
const PROMPT_ID = "mg_01jcz8k3m5n6p7q8r9s0t00001"

const settle = () => new Promise((resolve) => setTimeout(resolve, 20))
const disposers: (() => void)[] = []

afterEach(() => {
  for (const dispose of disposers.splice(0)) dispose()
})

const clientFor = (engine: FakeEngine) =>
  connectEngine({ baseUrl: engine.baseUrl, fetch: engine.fetch, workspace: WORKSPACE, throwOnError: true })

const ACKNOWLEDGEMENT_PATH = "/policy-hold/acknowledgement"

const offlineAcknowledgement = (engine: FakeEngine) =>
  connectEngine({
    baseUrl: engine.baseUrl,
    fetch: Object.assign((input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
      const request = new Request(input, init)
      return new URL(request.url).pathname.endsWith(ACKNOWLEDGEMENT_PATH)
        ? Promise.reject(new TypeError("engine unreachable"))
        : engine.handle(request)
    }, fetch),
    workspace: WORKSPACE,
    throwOnError: true,
  })

const sent = (engine: FakeEngine, operationId: string) =>
  engine.received().filter((request) => request.operationId === operationId)

const heldSession = (policyClass: PolicyHold["class"] = "file_delete"): AgentSession => {
  const body = recordedExchange("getSession", "basic").response.body
  const session = typeof body === "object" && body !== null && "data" in body ? body.data : undefined
  return zAgentSession.parse({
    ...zAgentSession.parse(session),
    id: SESSION_ID,
    policyHold: {
      class: policyClass,
      heldAt: "2024-11-14T02:07:40.000Z",
      reason: "session_limit",
      acknowledgementRequired: true,
    },
  })
}

const prompt: PromptMessage = {
  id: PROMPT_ID,
  sessionId: SESSION_ID,
  role: "user",
  order: 1,
  createdAt: "2024-11-14T02:06:40.000Z",
  agent: "build",
  model: { providerId: "gateway", modelId: "sonnet" },
}

const refusingElevated: ExecutionStatus = { elevated: true, kinds: ["administrators"], effective: "refuse" }

type HarnessOptions = {
  readonly session?: AgentSession | undefined
  readonly execution?: ExecutionStatus | undefined
  readonly refuseAcknowledgement?: boolean
}

function holdHarness(options: HarnessOptions = {}) {
  const engine = createFakeEngine()
  const failures: string[] = []
  const acknowledgeFailures: string[] = []
  const cleared: string[] = []
  const signals = createRoot((dispose) => {
    disposers.push(dispose)
    return createPolicySignals()
  })
  const [session, setSession] = createSignal<AgentSession | undefined>(
    "session" in options ? options.session : heldSession(),
  )
  const hold = createRoot((dispose) => {
    disposers.push(dispose)
    return createPolicyHold({
      sessionId: () => SESSION_ID,
      session,
      client: () => (options.refuseAcknowledgement ? offlineAcknowledgement(engine) : clientFor(engine)),
      signals,
      clearStoredHold: (id) => {
        cleared.push(id)
        setSession((current) => (current ? { ...current, policyHold: undefined } : current))
      },
      latestPrompt: () => prompt,
      execution: () =>
        "execution" in options ? options.execution : { elevated: false, kinds: [], effective: "refuse" },
      onFailed: () => failures.push("failed"),
      onAcknowledgeFailed: () => acknowledgeFailures.push("failed"),
    })
  })
  return { engine, hold, signals, failures, acknowledgeFailures, cleared }
}

const sentText = (engine: FakeEngine) =>
  sent(engine, "startTurn").map((request) => {
    const body = request.body
    return typeof body === "object" && body !== null && "blocks" in body ? body.blocks : undefined
  })

describe("createPolicyHold", () => {
  test("holds the session while the engine needs an acknowledgement", () => {
    const { hold } = holdHarness()
    expect(hold.hold()).toEqual({ action: "file_delete" })
    expect(hold.retryOffered("file_delete")).toBe(true)
  })

  test("Continue without it acknowledges the hold, then asks the agent to go on without the action", async () => {
    const { engine, hold, cleared, failures } = holdHarness()
    await hold.choose("continue")
    expect(sent(engine, "acknowledgePolicyHold").map((request) => request.pathParams.sessionId)).toEqual([SESSION_ID])
    expect(sentText(engine)).toEqual([
      [expect.objectContaining({ type: "text", text: "Continue without that action." })],
    ])
    expect(sent(engine, "startTurn")[0]?.body).toMatchObject({
      agent: "build",
      model: { providerId: "gateway", modelId: "sonnet" },
    })
    expect(cleared).toEqual([SESSION_ID])
    expect(hold.hold()).toBeUndefined()
    expect(failures).toEqual([])
  })

  test("Retry acknowledges the hold, then asks the agent to try again", async () => {
    const { engine, hold } = holdHarness()
    await hold.choose("retry")
    expect(sent(engine, "acknowledgePolicyHold")).toHaveLength(1)
    expect(sentText(engine)).toEqual([[expect.objectContaining({ type: "text", text: "Try that again." })]])
  })

  test("a choice after a stopped turn with no hold sends the prompt without acknowledging", async () => {
    const { engine, hold } = holdHarness({ session: undefined })
    expect(hold.hold()).toBeUndefined()
    await hold.choose("retry")
    expect(sent(engine, "acknowledgePolicyHold")).toHaveLength(0)
    expect(sentText(engine)).toEqual([[expect.objectContaining({ type: "text", text: "Try that again." })]])
  })

  test("a failed acknowledgement keeps the hold and sends nothing", async () => {
    const { engine, hold, acknowledgeFailures, cleared } = holdHarness({ refuseAcknowledgement: true })
    await hold.choose("continue")
    expect(acknowledgeFailures).toEqual(["failed"])
    expect(sent(engine, "startTurn")).toHaveLength(0)
    expect(cleared).toEqual([])
    expect(hold.hold()).toEqual({ action: "file_delete" })
  })

  test("never retries an elevated block while the engine still refuses it", async () => {
    const { engine, hold } = holdHarness({ session: heldSession("elevated_execution"), execution: refusingElevated })
    expect(hold.retryOffered("elevated_execution")).toBe(false)
    await hold.choose("retry")
    expect(sent(engine, "acknowledgePolicyHold")).toHaveLength(0)
    expect(sent(engine, "startTurn")).toHaveLength(0)
    await hold.choose("continue")
    expect(sent(engine, "acknowledgePolicyHold")).toHaveLength(1)
    expect(sentText(engine)).toEqual([[expect.objectContaining({ text: "Continue without that action." })]])
  })

  test("a session the engine refused with policy_hold is held until it is acknowledged", async () => {
    const { hold, signals } = holdHarness()
    await hold.choose("continue")
    signals.markHeldByRefusal(SESSION_ID)
    expect(hold.hold()).toEqual({ action: undefined })
    await hold.choose("continue")
    expect(hold.hold()).toBeUndefined()
  })
})

function processHarness() {
  const engine = createFakeEngine()
  const bus = createGlobalEmitter<FramesByName>()
  const failures: string[] = []
  const processes = createRoot((dispose) => {
    disposers.push(dispose)
    return createBackgroundProcesses({
      client: () => clientFor(engine),
      sessionId: () => SESSION_ID,
      events: bus,
      onStopFailed: () => failures.push("failed"),
    })
  })
  return { engine, bus, processes, failures }
}

describe("createBackgroundProcesses", () => {
  test("lists the session's background processes", async () => {
    const { processes } = processHarness()
    await settle()
    expect(processes.processes().map((process) => process.description)).toEqual(["Start the dev server"])
  })

  test("refreshes when a turn of the session finishes", async () => {
    const { engine, bus } = processHarness()
    await settle()
    const before = sent(engine, "listBackgroundProcesses").length
    bus.emit("session.turn.finished", {
      event: "session.turn.finished",
      workspace: WORKSPACE,
      data: { sessionId: SESSION_ID },
    })
    bus.emit("session.turn.finished", {
      event: "session.turn.finished",
      workspace: WORKSPACE,
      data: { sessionId: "sn_01jcz8k3m5n6p7q8r9s0t00099" },
    })
    await settle()
    expect(sent(engine, "listBackgroundProcesses").length).toBe(before + 1)
  })

  test("Stop ends the process and lists again", async () => {
    const { engine, processes, failures } = processHarness()
    await settle()
    await processes.stop("bp_3f9a1c2d4e5b6a70")
    expect(sent(engine, "stopBackgroundProcess").map((request) => request.pathParams)).toEqual([
      { sessionId: SESSION_ID, processId: "bp_3f9a1c2d4e5b6a70" },
    ])
    expect(failures).toEqual([])
  })
})
