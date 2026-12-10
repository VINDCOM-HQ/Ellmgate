import { describe, expect, it } from "bun:test"
import heldSession from "../../../../packages/sdk/contract/v1/fixtures/AgentSession.policy-hold.json"
import processList from "../../../../packages/sdk/contract/v1/fixtures/BackgroundProcessList.one.json"
import policyBlockedFrame from "../../../../packages/sdk/contract/v1/fixtures/EventFrame.session.policy_blocked.json"
import organisationBlock from "../../../../packages/sdk/contract/v1/fixtures/MessageBlock.toolCall-organisation-class.json"
import elevatedBlock from "../../../../packages/sdk/contract/v1/fixtures/MessageBlock.toolCall-elevated-execution.json"
import elevatedHold from "../../../../packages/sdk/contract/v1/fixtures/PolicyHold.elevated-execution.json"
import refusalClasses from "../../../../packages/platform-core/src/schemas/policy-refusal-classes.json"
import { parseEventData } from "../panel/engine-events"
import { parseHostMessage, parseWebviewMessage, type HostToWebviewMessage } from "../panel/protocol"
import { reduce, initialState, policyRetryOffered, sendBlocked, type ChatState } from "./store"
import { Transcript } from "./message-view"
import { BackgroundProcessList, ElevatedBanner, PolicyHoldCard, UpdateRequiredCard } from "./policy-view"
import { actionText, HOLD_SEND_BLOCKED } from "./policy-text"
import { panelFailureText } from "./panel-failure-text"
import { snapshotToMessages } from "./transcript-map"

type RenderedNode = string | RenderedElement

interface RenderedElement {
  tag: string
  props: Readonly<Record<string, unknown>>
  children: RenderedNode[]
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null
}

function render(node: unknown): RenderedNode[] {
  if (typeof node === "string" || typeof node === "number") return [String(node)]
  if (Array.isArray(node)) return node.flatMap(render)
  if (!isRecord(node)) return []
  const props = isRecord(node.props) ? node.props : {}
  if (typeof node.type === "function") return render(Reflect.apply(node.type, undefined, [props]))
  if (typeof node.type !== "string") return []
  return [{ tag: node.type, props, children: render(props.children) }]
}

function elementsOf(nodes: RenderedNode[]): RenderedElement[] {
  return nodes.flatMap((node) => (typeof node === "string" ? [] : [node, ...elementsOf(node.children)]))
}

function textOf(nodes: RenderedNode[]): string {
  return nodes.map((node) => (typeof node === "string" ? node : textOf(node.children))).join("")
}

const withAction = (nodes: RenderedNode[], action: string) =>
  elementsOf(nodes).filter((element) => element.props["data-action"] === action)

const withRole = (nodes: RenderedNode[], role: string) =>
  elementsOf(nodes).filter((element) => element.props.role === role)

const SESSION_ID = "sn_01jcz8k3m5n6p7q8r9s0t00001"
const hold = heldSession.policyHold

function host(state: ChatState, message: unknown): ChatState {
  const parsed = parseHostMessage(message)
  if (!parsed) throw new Error(`the host message did not parse: ${JSON.stringify(message)}`)
  return reduce(state, { kind: "host", message: parsed })
}

function frame(state: ChatState, raw: unknown): ChatState {
  const parsed = parseEventData(JSON.stringify(raw))
  if (!parsed) throw new Error("the frame did not parse")
  return host(state, { type: "engine.event.received", frame: parsed } satisfies HostToWebviewMessage)
}

const active: ChatState = { ...initialState, activeSessionId: SESSION_ID }

describe("the session hold", () => {
  it("holds the session at the per-session limit, refuses sending with the paused message and keeps the hold until it is resolved", () => {
    const held = host({ ...active, streaming: true }, { type: "policy.hold.changed", sessionId: SESSION_ID, hold })
    expect(held.policyHold).toEqual({ action: "file_delete", pending: false })
    expect(held.streaming).toBe(false)
    expect(sendBlocked(held)).toBe(true)
    expect(reduce(held, { kind: "submit" })).toBe(held)
    const refusedSend = reduce(held, { kind: "sendRefused" })
    expect(refusedSend.error).toBe(
      "This chat is paused. Choose Retry or Continue without it before you send anything else.",
    )
    expect(refusedSend.policyHold).toEqual(held.policyHold)
    expect(HOLD_SEND_BLOCKED).toBe(refusedSend.error ?? "")
    const pending = reduce(held, { kind: "choosePolicy" })
    expect(pending.policyHold?.pending).toBe(true)
    expect(pending.streaming).toBe(true)
    const refused = host(pending, { type: "panel.operation.failed", code: "policy_hold_acknowledge_failed" })
    expect(refused.policyHold).toEqual({ action: "file_delete", pending: false })
    expect(refused.streaming).toBe(false)
    expect(refused.error).toBe("The chat could not be resumed. Check your connection and try again.")
    expect(panelFailureText("policy_hold_acknowledge_failed")).toBe(
      "The chat could not be resumed. Check your connection and try again.",
    )
    const cleared = host(held, { type: "policy.hold.changed", sessionId: SESSION_ID, hold: null })
    expect(cleared.policyHold).toBeUndefined()
    expect(sendBlocked(cleared)).toBe(false)
  })

  it("does not hold for a turn the policy ended without the session limit", () => {
    const state = frame(active, policyBlockedFrame)
    expect(state.policyHold).toBeUndefined()
    const limited = frame(active, {
      ...policyBlockedFrame,
      data: {
        ...policyBlockedFrame.data,
        hold: { ...policyBlockedFrame.data.hold, reason: "session_limit", acknowledgementRequired: true },
      },
    })
    expect(limited.policyHold).toEqual({ action: "file_delete", pending: false })
  })

  it("does not hold for the elevated floor, which needs no acknowledgement", () => {
    const state = frame(active, { ...policyBlockedFrame, data: { ...policyBlockedFrame.data, hold: elevatedHold } })
    expect(state.policyHold).toBeUndefined()
    expect(sendBlocked(state)).toBe(false)
  })

  it("ignores the hold of another session", () => {
    const other = host(active, { type: "policy.hold.changed", sessionId: "sn_01jcz8k3m5n6p7q8r9s0t00099", hold })
    expect(other.policyHold).toBeUndefined()
  })

  it("renders the hold with Retry then a filled Continue without it, naming only the kind of action", () => {
    const view = { action: "file_delete" as const, pending: false }
    const calls: string[] = []
    const nodes = render(PolicyHoldCard({ hold: view, retry: true, onChoose: (choice) => calls.push(choice) }))
    expect(withRole(nodes, "alert")).toHaveLength(1)
    expect(textOf(nodes)).toBe(
      "Paused by your organisation's policyYour organisation's policy blocked deleting files several times in this chat, so the chat is paused. Choose how to go on before you send another message.RetryContinue without it",
    )
    const buttons = elementsOf(nodes).filter((element) => element.tag === "button")
    expect(buttons.map((button) => button.props["data-action"])).toEqual(["policy-retry", "policy-continue"])
    expect(buttons.map((button) => button.props.class)).toEqual(["eg-btn eg-btn--ghost", "eg-btn eg-btn--primary"])
    for (const action of ["policy-retry", "policy-continue"]) {
      const onClick = withAction(nodes, action)[0]?.props.onClick
      if (typeof onClick === "function") Reflect.apply(onClick, undefined, [])
    }
    expect(calls).toEqual(["retry", "continue"])
    const withoutRetry = render(PolicyHoldCard({ hold: view, retry: false, onChoose: () => undefined }))
    expect(withAction(withoutRetry, "policy-retry")).toHaveLength(0)
    expect(withAction(withoutRetry, "policy-continue")).toHaveLength(1)
  })

  it("sends the choice through the protocol, never free text", () => {
    expect(
      parseWebviewMessage({ type: "policy.choose", choice: "retry", acknowledgeHold: true, agent: "build" }),
    ).toEqual({ type: "policy.choose", choice: "retry", acknowledgeHold: true, agent: "build" })
    expect(parseWebviewMessage({ type: "policy.choose", choice: "continue", acknowledgeHold: false })).toEqual({
      type: "policy.choose",
      choice: "continue",
      acknowledgeHold: false,
    })
    expect(parseWebviewMessage({ type: "policy.choose", choice: "rm -rf", acknowledgeHold: false })).toBeUndefined()
    expect(parseWebviewMessage({ type: "policyHold.resolve", retryText: "again" })).toBeUndefined()
  })
})

describe("the kind of action", () => {
  it("uses the shared contract's label for every refusal class and a plain phrase otherwise", () => {
    for (const entry of refusalClasses.classes) expect(actionText(entry.id)).toBe(entry.label)
    expect(actionText(undefined)).toBe("an action")
    expect(actionText("not_a_class")).toBe("an action")
  })
})

describe("a turn the organisation's policy ended", () => {
  const turn = (finishReason = "policy_blocked", block: unknown = organisationBlock) =>
    snapshotToMessages([
      {
        id: "mg_01jcz8k3m5n6p7q8r9s0t00001",
        role: "user",
        order: 1,
        blocks: [
          { id: "bk_p", messageId: "mg_01jcz8k3m5n6p7q8r9s0t00001", order: 1, type: "text", text: "Clean the build" },
        ],
      },
      {
        id: "mg_01jcz8k3m5n6p7q8r9s0t00002",
        role: "assistant",
        order: 2,
        finishReason,
        blocks: [block],
      },
    ])

  it("shows a calm notice naming only the kind of action, never the rule", () => {
    const nodes = render(Transcript({ messages: turn(), streaming: false }))
    const notices = withRole(nodes, "status")
    expect(notices).toHaveLength(1)
    const card = elementsOf(nodes).filter((element) => element.props.class === "eg-policy-notice")
    expect(card.map((element) => element.props["data-tone"])).toEqual(["info"])
    expect(textOf(notices)).toBe(
      "Your organisation's policy blocked deleting files. The agent stopped so you can review.",
    )
    expect(textOf(notices)).not.toContain("python")
  })

  it("offers Retry then a quiet Continue without it on the last stopped turn", () => {
    const calls: string[] = []
    const nodes = render(
      Transcript({
        messages: turn(),
        streaming: false,
        policyChoice: { retry: true, onChoose: (choice) => calls.push(choice) },
      }),
    )
    const buttons = elementsOf(nodes).filter((element) => element.tag === "button")
    expect(buttons.map((button) => textOf(button.children))).toEqual(["Retry", "Continue without it"])
    expect(buttons.map((button) => button.props.class)).toEqual(["eg-btn eg-btn--ghost", "eg-btn eg-btn--quiet"])
    for (const button of buttons) {
      const onClick = button.props.onClick
      if (typeof onClick === "function") Reflect.apply(onClick, undefined, [])
    }
    expect(calls).toEqual(["retry", "continue"])
  })

  it("offers nothing while the agent is working or once a later turn started", () => {
    const choice = { retry: true, onChoose: () => undefined }
    const working = render(Transcript({ messages: turn(), streaming: true, policyChoice: choice }))
    expect(elementsOf(working).filter((element) => element.tag === "button")).toHaveLength(0)
    const later = [
      ...turn(),
      ...snapshotToMessages([{ id: "mg_01jcz8k3m5n6p7q8r9s0t00003", role: "user", order: 3, blocks: [] }]),
    ]
    const after = render(Transcript({ messages: later, streaming: false, policyChoice: choice }))
    expect(elementsOf(after).filter((element) => element.tag === "button")).toHaveLength(0)
  })

  it("says the agent stopped again at the turn limit and offers nothing", () => {
    const nodes = render(
      Transcript({
        messages: turn("policy_block_limit"),
        streaming: false,
        policyChoice: { retry: true, onChoose: () => undefined },
      }),
    )
    expect(textOf(withRole(nodes, "status"))).toBe(
      "Your organisation's policy blocked deleting files again, so the agent stopped.",
    )
    expect(elementsOf(nodes).filter((element) => element.tag === "button")).toHaveLength(0)
  })

  it("uses a plain phrase when the kind of action is not known, and nothing for a normal finish", () => {
    const unknown = snapshotToMessages([
      { id: "mg_a", role: "user", order: 1, blocks: [] },
      { id: "mg_b", role: "assistant", order: 2, finishReason: "policy_blocked", blocks: [] },
    ])
    expect(textOf(withRole(render(Transcript({ messages: unknown, streaming: false })), "status"))).toBe(
      "Your organisation's policy blocked an action. The agent stopped so you can review.",
    )
    const normal = snapshotToMessages([{ id: "mg_c", role: "assistant", order: 1, finishReason: "stop", blocks: [] }])
    expect(withRole(render(Transcript({ messages: normal, streaming: false })), "status")).toHaveLength(0)
  })

  it("names the elevated floor and drops Retry when the stopped turn's class is not offered Retry", () => {
    const nodes = render(
      Transcript({
        messages: turn("policy_blocked", elevatedBlock),
        streaming: false,
        policyChoice: { retry: false, onChoose: () => undefined },
      }),
    )
    expect(textOf(withRole(nodes, "status"))).toBe(
      "Your organisation's policy blocked running commands or using files with administrator rights. The agent stopped so you can review.",
    )
    expect(withAction(nodes, "policy-retry")).toHaveLength(0)
    expect(withAction(nodes, "policy-continue")).toHaveLength(1)
  })
})

describe("Retry on the elevated floor", () => {
  const refusing = { elevated: true, kinds: ["administrators" as const], effective: "refuse" as const }

  it("is not offered while the engine runs elevated and refuses, or before its status is known", () => {
    expect(policyRetryOffered("elevated_execution", refusing)).toBe(false)
    expect(policyRetryOffered("elevated_execution", undefined)).toBe(false)
  })

  it("is offered once the engine no longer refuses, and always for other classes", () => {
    expect(policyRetryOffered("elevated_execution", { ...refusing, elevated: false })).toBe(true)
    expect(policyRetryOffered("elevated_execution", { ...refusing, effective: "approve" })).toBe(true)
    expect(policyRetryOffered("file_delete", refusing)).toBe(true)
    expect(policyRetryOffered(undefined, undefined)).toBe(true)
  })
})

describe("the elevated banner", () => {
  const status = (effective: "refuse" | "approve" | "allow", elevated = true) => ({
    elevated,
    kinds: elevated ? ["administrators" as const] : [],
    effective,
  })

  it("keeps the engine's execution status and forgets it when it cannot be read", () => {
    const known = host(active, { type: "execution.changed", execution: status("refuse") })
    expect(known.execution).toEqual(status("refuse"))
    expect(host(known, { type: "execution.changed", execution: null }).execution).toBeUndefined()
  })

  it("shows nothing when the engine is not elevated or its status is unknown", () => {
    expect(ElevatedBanner({ execution: status("allow", false) })).toBeNull()
    expect(ElevatedBanner({ execution: undefined })).toBeNull()
  })

  it("says the tools are off under Refuse, as a persistent warning with no dismiss", () => {
    const nodes = render(ElevatedBanner({ execution: status("refuse") }))
    const banner = withRole(nodes, "status")
    expect(banner).toHaveLength(1)
    expect(banner[0]?.props["data-tone"]).toBe("warning")
    expect(textOf(nodes)).toBe(
      "Running with administrator rightsEllmgate is running with administrator rights, so your organisation has turned off commands and local files. Close Ellmgate and start it as a normal user. If this machine must run elevated, ask your administrator to allow it for this device.",
    )
    expect(elementsOf(nodes).filter((element) => element.tag === "button")).toHaveLength(0)
  })

  it("says every tool call asks first under Allow with approval, and that tools run elevated under Allow", () => {
    const approve = render(ElevatedBanner({ execution: status("approve") }))
    expect(withRole(approve, "status")[0]?.props["data-tone"]).toBe("info")
    expect(textOf(approve)).toBe(
      "Running with administrator rightsEllmgate is running with administrator rights. Your organisation allows commands and local files with approval, so every tool call asks you first.",
    )
    const allow = render(ElevatedBanner({ execution: status("allow") }))
    expect(withRole(allow, "status")[0]?.props["data-tone"]).toBe("info")
    expect(textOf(allow)).toBe(
      "Running with administrator rightsEllmgate is running with administrator rights. Your organisation allows commands and local files to run with those rights.",
    )
  })
})

describe("update required", () => {
  it("blocks sending and shows the update message with no retry", () => {
    const state = host({ ...active, streaming: true }, { type: "engine.update_required" })
    expect(state.updateRequired).toBe(true)
    expect(state.streaming).toBe(false)
    expect(sendBlocked(state)).toBe(true)
    const nodes = render(UpdateRequiredCard())
    expect(textOf(nodes)).toBe(
      "Update neededYour organisation's policy needs a newer version of Ellmgate. Ask your IT team to update it.",
    )
    expect(elementsOf(nodes).filter((element) => element.tag === "button")).toHaveLength(0)
  })
})

describe("background processes", () => {
  const processes = processList.data

  it("keeps the session's processes and a pending Stop until the process is gone", () => {
    const listed = host(active, { type: "background_processes.changed", sessionId: SESSION_ID, processes })
    expect(listed.backgroundProcesses.map((process) => process.description)).toEqual(["Start the dev server"])
    const asking = reduce(listed, { kind: "askStop", processId: "bp_3f9a1c2d4e5b6a70" })
    expect(asking.confirmingStop).toBe("bp_3f9a1c2d4e5b6a70")
    expect(reduce(asking, { kind: "cancelStop" }).confirmingStop).toBeUndefined()
    const gone = host(asking, { type: "background_processes.changed", sessionId: SESSION_ID, processes: [] })
    expect(gone.backgroundProcesses).toEqual([])
    expect(gone.confirmingStop).toBeUndefined()
  })

  it("shows nothing when there are none", () => {
    expect(
      BackgroundProcessList({
        processes: [],
        open: true,
        onToggle: () => undefined,
        onAskStop: () => undefined,
        onCancel: () => undefined,
        onConfirm: () => undefined,
      }),
    ).toBeNull()
  })

  it("lists each process with its start time and asks before stopping it", () => {
    const asked: string[] = []
    const confirmed: string[] = []
    const props = {
      processes,
      open: true,
      onToggle: () => undefined,
      onAskStop: (id: string) => asked.push(id),
      onCancel: () => undefined,
      onConfirm: (id: string) => confirmed.push(id),
    }
    const listed = render(BackgroundProcessList(props))
    expect(textOf(listed)).toContain("Background processes1")
    expect(textOf(listed)).toContain("Start the dev server")
    expect(textOf(listed)).toContain("Started ")
    const stop = withAction(listed, "background-stop")[0]?.props.onClick
    if (typeof stop === "function") Reflect.apply(stop, undefined, [])
    expect(asked).toEqual(["bp_3f9a1c2d4e5b6a70"])
    expect(confirmed).toEqual([])

    const confirming = render(BackgroundProcessList({ ...props, confirming: "bp_3f9a1c2d4e5b6a70" }))
    expect(textOf(confirming)).toContain('Stop "Start the dev server"? Anything it is doing will end.')
    const confirm = withAction(confirming, "background-confirm")[0]?.props.onClick
    if (typeof confirm === "function") Reflect.apply(confirm, undefined, [])
    expect(confirmed).toEqual(["bp_3f9a1c2d4e5b6a70"])
    expect(parseWebviewMessage({ type: "backgroundProcess.stop", processId: "bp_3f9a1c2d4e5b6a70" })).toBeDefined()
  })
})
