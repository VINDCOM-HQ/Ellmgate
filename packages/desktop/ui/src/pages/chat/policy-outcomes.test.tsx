import { afterEach, describe, expect, test } from "bun:test"
import type { JSX } from "solid-js"
import { createStore } from "solid-js/store"
import { render } from "solid-js/web"
import type {
  ApprovalDecision,
  EventFrame,
  ExecutionStatus,
  MessageBlock,
  SessionMessage,
  TurnError,
} from "@ellmgate-ai/sdk"
import { zApprovalRequestList, zEventFrame, zMessageList } from "@ellmgate-ai/sdk/engine-zod"
import { ORGANISATION_REFUSAL_TEXT } from "@ellmgate-ai/sdk/refusal-text"
import { recordedExchange } from "@ellmgate-ai/sdk/testing"
import { ChatTurn } from "@ellmgate-ai/ui/chat/turn"
import { strings as kit } from "@ellmgate-ai/ui/locales/en"
import { strings as kitGerman } from "@ellmgate-ai/ui/locales/de"
import { fillTemplate, KitStringsProvider, type KitStringParams } from "@ellmgate-ai/ui/providers/kit-strings"
import { SessionDataProvider } from "@ellmgate-ai/ui/providers/session-data"
import { dict as desktop } from "@/i18n/en"
import { applyDirectoryEvent } from "@/context/workspace/store/event-reducer"
import { createDirectoryState } from "@/context/workspace/store/directory-state"
import { SessionPromptDock, type PolicyHoldProps } from "./session-prompt-dock"
import { BackgroundProcessList } from "./policy/background-processes"
import { PolicyBlockNotice } from "./policy/policy-notices"
import { zBackgroundProcessList } from "@ellmgate-ai/sdk/engine-zod"

const WORKSPACE = "/home/dev/projects/atlas"
const DENIED_BLOCK_ID = "bk_01jcz8k3m5n6p7q8r9s0t00010"
const CONTENT_POLICY_MESSAGE = "Your organisation's content policy blocked this prompt."
const TOOL_DENIED_MESSAGE = "A tool this turn needed is not allowed."
const WEB_POLICY_MESSAGE =
  "This organisation's web access policy does not permit example.test. Do not try to reach it another way."
const SHELL_RULE = `Your organisation's policy does not allow running commands "rm *".`
const AGENT_RULE_MESSAGE = "Blocked by this agent's permissions: edit is not allowed."
const BUILT_IN_RULE_MESSAGE = "Blocked by a built-in rule: this path is protected."

const POLICY_FAILURES: readonly TurnError[] = [
  { code: "content_policy_blocked", message: CONTENT_POLICY_MESSAGE },
  { code: "tool_denied", message: TOOL_DENIED_MESSAGE },
]

const hook = {
  permissionFrame: '[data-component="call-frame"][data-permission="true"]',
  callTitle: '[data-slot="call-title"]',
  callSubtitle: '[data-slot="call-subtitle"]',
  approvalActions: '[data-slot="approval-actions"]',
  composer: '[data-component="composer"]',
  callError: '[data-component="call-error"]',
  blockedCall: '[data-component="call-error"][data-denied="blocked"]',
  rejectedCall: '[data-component="call-error"][data-denied="rejected"]',
  errorTitle: '[data-slot="part-error-title"]',
  errorText: '[data-slot="part-error-text"]',
  errorCard: '[data-component="tile"]',
  policyDetail: '[data-slot="part-error-detail"]',
  policyDetailText: '[data-slot="part-error-detail-text"]',
  detailToggle: '[data-slot="expander-toggle"]',
  turn: '[data-component="turn"]',
  errorTile: '[data-component="tile"][data-tone="error"]',
  sessionScope: '[data-slot="approval-session-scope"]',
  policyHold: '[data-component="policy-hold"]',
  policyHoldText: '[data-slot="policy-hold-text"]',
  policyRetry: '[data-action="policy-retry"]',
  policyContinue: '[data-action="policy-continue"]',
  elevatedBanner: '[data-component="elevated-banner"]',
  elevatedTitle: '[data-slot="elevated-banner-title"]',
  elevatedText: '[data-slot="elevated-banner-text"]',
  updateRequired: '[data-component="update-required"]',
  updateRequiredText: '[data-slot="update-required-text"]',
  policyBlockNotice: '[data-component="policy-block-notice"]',
  backgroundProcesses: '[data-component="background-processes"]',
  backgroundToggle: '[data-slot="background-toggle"]',
  backgroundCount: '[data-slot="background-count"]',
  backgroundDescription: '[data-slot="background-description"]',
  backgroundStarted: '[data-slot="background-started"]',
}

type Verdict = ApprovalDecision["decision"]

const isDesktopKey = (key: string): key is keyof typeof desktop => key in desktop
const t = (key: string, vars?: KitStringParams) => fillTemplate(isDesktopKey(key) ? desktop[key] : key, vars)

const recordedTurn = () => zMessageList.parse(recordedExchange("listMessages", "turn").response.body).data
const recordedApproval = () => {
  const approval = zApprovalRequestList.parse(recordedExchange("listApprovalRequests", "one").response.body).data[0]
  if (!approval) throw new Error("the recorded approval exchange holds no approval")
  return approval
}

const frame = (value: unknown): EventFrame => zEventFrame.parse(value)
const messageChanged = (message: SessionMessage) =>
  frame({ event: "message.changed", workspace: WORKSPACE, data: { message: { ...message, blocks: undefined } } })
const blockChanged = (block: MessageBlock) =>
  frame({ event: "message.block.changed", workspace: WORKSPACE, data: { block } })

function engineDirectory() {
  const [store, setStore] = createStore(
    createDirectoryState({ localMeta: undefined, iconOverride: undefined, repo: undefined }),
  )
  const apply = (event: EventFrame) =>
    applyDirectoryEvent({ frame: event, store, setStore, push: () => undefined, directory: WORKSPACE })
  return { store, apply }
}

function streamTurn(apply: (event: EventFrame) => void, messages: readonly SessionMessage[]) {
  for (const message of messages) {
    apply(messageChanged(message))
    for (const block of message.blocks ?? []) apply(blockChanged(block))
  }
}

const mounted: (() => void)[] = []

function mount(view: () => JSX.Element) {
  const host = document.createElement("div")
  document.body.appendChild(host)
  const dispose = render(view, host)
  mounted.push(() => {
    dispose()
    host.remove()
  })
  return host
}

afterEach(() => {
  for (const cleanup of mounted.splice(0)) cleanup()
})

function promptAndReply() {
  const [prompt, reply] = recordedTurn()
  if (prompt?.role !== "user" || reply?.role !== "assistant")
    throw new Error("the recorded turn is not a prompt and reply")
  return { prompt, reply }
}

function failedReply(error: TurnError): SessionMessage[] {
  const { prompt, reply } = promptAndReply()
  return [prompt, { ...reply, finishReason: undefined, error, blocks: [] }]
}

type Refusal = {
  readonly failure: "policy_denied" | "permission_denied" | "permission_rejected"
  readonly errorMessage: string
  readonly feedback?: string
  readonly refusalSource?: "organisation" | "agent" | "built_in"
  readonly policyDetail?: string
}

function deniedCall(refusal: Refusal): SessionMessage[] {
  const { prompt, reply } = promptAndReply()
  const denied: MessageBlock = {
    id: DENIED_BLOCK_ID,
    sessionId: reply.sessionId,
    messageId: reply.id,
    order: 7,
    type: "tool_call",
    callId: "tc_policy_denied",
    toolName: "webfetch",
    executor: "engine",
    progress: {
      status: "failed",
      input: { url: "https://example.test" },
      ...refusal,
      startedAt: "2024-11-14T02:06:41.000Z",
      endedAt: "2024-11-14T02:06:41.010Z",
    },
  }
  return [prompt, { ...reply, blocks: [denied] }]
}

const organisationDeniedCall = (failure: "policy_denied" | "permission_denied", policyDetail: string) =>
  deniedCall({ failure, errorMessage: ORGANISATION_REFUSAL_TEXT, refusalSource: "organisation", policyDetail })

const germanKit = {
  locale: () => "de",
  t: (key: keyof typeof kitGerman, params?: KitStringParams) => fillTemplate(kitGerman[key], params),
}

function mountTurn(messages: readonly SessionMessage[], showSteps: boolean, language?: "de") {
  const engine = engineDirectory()
  streamTurn(engine.apply, messages)
  const prompt = messages[0]
  if (!prompt) throw new Error("a turn needs its prompt")
  const turn = () => (
    <SessionDataProvider store={engine.store} directory={WORKSPACE}>
      <ChatTurn sessionId={prompt.sessionId} turnId={prompt.id} showSteps={showSteps} />
    </SessionDataProvider>
  )
  return mount(() =>
    language === "de" ? <KitStringsProvider strings={germanKit}>{turn()}</KitStringsProvider> : turn(),
  )
}

type DockOptions = {
  readonly allowForSession?: boolean
  readonly withdrawn?: boolean
  readonly policyHold?: PolicyHoldProps
  readonly updateRequired?: boolean
  readonly approval?: boolean
  readonly execution?: ExecutionStatus
}

function mountDock(options: DockOptions = {}) {
  const engine = engineDirectory()
  const recorded = recordedApproval()
  const approval = { ...recorded, allowForSession: options.allowForSession ?? recorded.allowForSession }
  if (options.approval ?? true)
    engine.apply(frame({ event: "approval.requested", workspace: WORKSPACE, data: { approval } }))
  const pending = () => engine.store.permission[approval.sessionId]?.[0]
  const decisions: Verdict[] = []
  const host = mount(() => (
    <SessionPromptDock
      centered
      empty={false}
      questionRequest={() => undefined}
      permissionRequest={pending}
      blocked={Boolean(pending())}
      t={t}
      responding={false}
      sessionOfferWithdrawn={() => options.withdrawn ?? false}
      policyHold={options.policyHold}
      updateRequired={options.updateRequired}
      execution={options.execution}
      onDecide={(decision) => decisions.push(decision)}
      composer={<div data-component="composer" />}
      setPromptDockRef={() => undefined}
    />
  ))
  return { host, approval, decisions }
}

const approvalButtons = (host: HTMLElement) =>
  [...(host.querySelector(hook.approvalActions)?.querySelectorAll("button") ?? [])].map((button) => button.textContent)

describe("an engine approval request", () => {
  test("renders the permission frame with the approval title, permission and patterns", () => {
    const { host, approval } = mountDock()
    const card = host.querySelector(hook.permissionFrame)
    expect(card).not.toBeNull()
    expect(card?.querySelector(hook.callTitle)?.textContent).toBe(desktop["attention.approval.title"])
    expect(card?.querySelector(hook.callSubtitle)?.textContent).toBe(approval.permission)
    expect(card?.textContent).toContain("git push")
    expect(host.querySelector(hook.composer)).toBeNull()
  })

  test("offers Allow for this session, scoped to this exact command, when the engine allows it", () => {
    const { host, decisions } = mountDock({ allowForSession: true })
    expect(approvalButtons(host)).toEqual([
      kit["kit.permit.deny"],
      kit["kit.permit.denyWhy"],
      desktop["approvals.session.allow"],
      kit["kit.permit.once"],
    ])
    expect(host.querySelector(hook.sessionScope)?.textContent).toBe(desktop["approvals.session.scope.command"])
    const buttons = [...(host.querySelector(hook.approvalActions)?.querySelectorAll("button") ?? [])]
    buttons.find((button) => button.textContent === desktop["approvals.session.allow"])?.click()
    buttons.find((button) => button.textContent === kit["kit.permit.once"])?.click()
    expect(decisions).toEqual(["allow_always", "allow_once"])
  })

  test("offers only once or deny when the policy asks every time, with no notice about it", () => {
    const { host } = mountDock({ allowForSession: false })
    expect(approvalButtons(host)).toEqual([kit["kit.permit.deny"], kit["kit.permit.denyWhy"], kit["kit.permit.once"]])
    expect(host.querySelector(hook.sessionScope)).toBeNull()
    expect(host.textContent).not.toContain("every time")
  })

  test("re-shows the same prompt without the session option after an older engine refuses it", () => {
    const { host } = mountDock({ allowForSession: true, withdrawn: true })
    expect(host.querySelector(hook.permissionFrame)?.textContent).toContain("git push")
    expect(approvalButtons(host)).toEqual([kit["kit.permit.deny"], kit["kit.permit.denyWhy"], kit["kit.permit.once"]])
    expect(host.querySelector(hook.sessionScope)).toBeNull()
  })
})

const buttonTexts = (host: HTMLElement, selector: string) =>
  [...(host.querySelector(selector)?.querySelectorAll("button") ?? [])].map((button) => button.textContent)

describe("a session held by the organisation's policy", () => {
  const holdProps = (calls: string[], retryOffered = true): PolicyHoldProps => ({
    hold: { action: "file_delete" },
    busy: false,
    retryOffered,
    onChoose: (choice) => calls.push(choice),
  })

  test("names the kind of action, offers Retry then Continue without it, and keeps the composer", () => {
    const calls: string[] = []
    const { host } = mountDock({ approval: false, policyHold: holdProps(calls) })
    const card = host.querySelector(hook.policyHold)
    expect(card?.getAttribute("role")).toBe("alert")
    expect(card?.querySelector('[data-slot="policy-hold-title"]')?.textContent).toBe(
      "Paused by your organisation's policy",
    )
    expect(card?.querySelector(hook.policyHoldText)?.textContent).toBe(
      "Your organisation's policy blocked deleting files several times in this chat, so the chat is paused. Choose how to go on before you send another message.",
    )
    expect(host.querySelector(hook.composer)).not.toBeNull()
    expect(buttonTexts(host, hook.policyHold)).toEqual(["Retry", "Continue without it"])
    const retry = host.querySelector(hook.policyRetry)
    const proceed = host.querySelector(hook.policyContinue)
    if (!(retry instanceof HTMLElement) || !(proceed instanceof HTMLElement)) throw new Error("no hold actions")
    retry.click()
    proceed.click()
    expect(calls).toEqual(["retry", "continue"])
    expect(card?.textContent).not.toContain("rm ")
  })

  test("leaves out Retry when it would only be refused again", () => {
    const { host } = mountDock({ approval: false, policyHold: holdProps([], false) })
    expect(host.querySelector(hook.policyRetry)).toBeNull()
    expect(host.querySelector(hook.policyContinue)).not.toBeNull()
  })
})

describe("the elevated banner", () => {
  const status = (elevated: boolean, effective: ExecutionStatus["effective"]): ExecutionStatus => ({
    elevated,
    kinds: elevated ? ["administrators"] : [],
    effective,
  })

  test("says tools are off and how to fix it when the organisation refuses an elevated engine", () => {
    const { host } = mountDock({ approval: false, execution: status(true, "refuse") })
    const banner = host.querySelector(hook.elevatedBanner)
    expect(banner?.getAttribute("role")).toBe("status")
    expect(banner?.getAttribute("data-tone")).toBe("warning")
    expect(banner?.querySelector(hook.elevatedTitle)?.textContent).toBe("Running with administrator rights")
    expect(banner?.querySelector(hook.elevatedText)?.textContent).toBe(desktop["policy.elevated.refuse"])
    expect(banner?.querySelectorAll("button")).toHaveLength(0)
    expect(host.querySelector(hook.composer)).not.toBeNull()
  })

  test("says every tool call asks first when the organisation allows it with approval", () => {
    const { host } = mountDock({ approval: false, execution: status(true, "approve") })
    const banner = host.querySelector(hook.elevatedBanner)
    expect(banner?.getAttribute("data-tone")).toBe("info")
    expect(banner?.querySelector(hook.elevatedText)?.textContent).toBe(desktop["policy.elevated.approve"])
  })

  test("says tools run with administrator rights when the organisation allows it", () => {
    const { host } = mountDock({ approval: false, execution: status(true, "allow") })
    expect(host.querySelector(hook.elevatedText)?.textContent).toBe(desktop["policy.elevated.allow"])
  })

  test("shows nothing when the engine is not elevated or its status is unknown", () => {
    expect(
      mountDock({ approval: false, execution: status(false, "refuse") }).host.querySelector(hook.elevatedBanner),
    ).toBeNull()
    expect(mountDock({ approval: false }).host.querySelector(hook.elevatedBanner)).toBeNull()
  })
})

describe("an engine that needs an update for the organisation's policy", () => {
  test("shows the blocking update message with no retry and no composer", () => {
    const { host } = mountDock({ approval: false, updateRequired: true })
    const card = host.querySelector(hook.updateRequired)
    expect(card?.querySelector(hook.updateRequiredText)?.textContent).toBe(
      "Your organisation's policy needs a newer version of Ellmgate. Ask your IT team to update it.",
    )
    expect(card?.querySelectorAll("button")).toHaveLength(0)
    expect(host.querySelector(hook.composer)).toBeNull()
  })
})

describe("a turn the organisation's policy ended", () => {
  test("shows a calm notice naming only the kind of action", () => {
    const host = mount(() => <PolicyBlockNotice stop={{ reason: "policy_blocked", action: "file_delete" }} t={t} />)
    const notice = host.querySelector(hook.policyBlockNotice)
    expect(notice?.getAttribute("role")).toBe("status")
    expect(notice?.textContent).toBe(
      "Your organisation's policy blocked deleting files. The agent stopped so you can review.",
    )
  })

  test("offers Retry then Continue without it on the latest stopped turn", () => {
    const calls: string[] = []
    const host = mount(() => (
      <PolicyBlockNotice
        stop={{ reason: "policy_blocked", action: "file_delete" }}
        t={t}
        choices={{ busy: false, retryOffered: true, onChoose: (choice) => calls.push(choice) }}
      />
    ))
    expect(buttonTexts(host, hook.policyBlockNotice)).toEqual(["Retry", "Continue without it"])
    const retry = host.querySelector(hook.policyRetry)
    const proceed = host.querySelector(hook.policyContinue)
    if (!(retry instanceof HTMLElement) || !(proceed instanceof HTMLElement)) throw new Error("no block actions")
    retry.click()
    proceed.click()
    expect(calls).toEqual(["retry", "continue"])
  })

  test("offers only Continue without it for an elevated block the engine still refuses", () => {
    const host = mount(() => (
      <PolicyBlockNotice
        stop={{ reason: "policy_blocked", action: "elevated_execution" }}
        t={t}
        choices={{ busy: false, retryOffered: false, onChoose: () => undefined }}
      />
    ))
    expect(
      host.querySelector(hook.policyBlockNotice)?.querySelector('[data-slot="policy-block-text"]')?.textContent,
    ).toBe(
      "Your organisation's policy blocked running commands or using files with administrator rights. The agent stopped so you can review.",
    )
    expect(buttonTexts(host, hook.policyBlockNotice)).toEqual(["Continue without it"])
  })

  test("says the agent stopped after repeated blocks, with no choices, and a plain phrase for an unknown action", () => {
    const host = mount(() => (
      <PolicyBlockNotice
        stop={{ reason: "policy_block_limit", action: undefined }}
        t={t}
        choices={{ busy: false, retryOffered: true, onChoose: () => undefined }}
      />
    ))
    expect(host.querySelector(hook.policyBlockNotice)?.textContent).toBe(
      "Your organisation's policy blocked an action again, so the agent stopped.",
    )
    expect(host.querySelectorAll("button")).toHaveLength(0)
  })
})

describe("background processes of the session", () => {
  const recordedProcesses = () =>
    zBackgroundProcessList.parse(recordedExchange("listBackgroundProcesses", "one").response.body).data

  test("lists each process with its start time and a Stop action", () => {
    const stopped: string[] = []
    const host = mount(() => (
      <BackgroundProcessList
        processes={recordedProcesses()}
        t={t}
        locale="en"
        stopping={() => false}
        onStop={(process) => stopped.push(process.id)}
      />
    ))
    const toggle = host.querySelector(hook.backgroundToggle)
    if (!(toggle instanceof HTMLElement)) throw new Error("no background toggle")
    expect(toggle.textContent).toContain(desktop["background.title"])
    expect(host.querySelector(hook.backgroundCount)?.textContent).toBe("1")
    toggle.click()
    expect(host.querySelector(hook.backgroundDescription)?.textContent).toBe("Start the dev server")
    expect(host.querySelector(hook.backgroundStarted)?.textContent).toStartWith("Started ")
    const stop = host.querySelector('[data-action="background-stop"]')
    if (!(stop instanceof HTMLElement)) throw new Error("no stop action")
    stop.click()
    expect(stopped).toEqual(["bp_3f9a1c2d4e5b6a70"])
  })

  test("shows nothing when the session has no background processes", () => {
    const host = mount(() => (
      <BackgroundProcessList processes={[]} t={t} locale="en" stopping={() => false} onStop={() => undefined} />
    ))
    expect(host.querySelector(hook.backgroundProcesses)).toBeNull()
    expect(host.textContent).toBe("")
  })
})

function visibleCardText(card: Element | null | undefined): string {
  if (!card) return ""
  const copy = card.cloneNode(true)
  if (!(copy instanceof Element)) return ""
  for (const disclosure of copy.querySelectorAll(hook.policyDetail)) disclosure.remove()
  return copy.textContent ?? ""
}

function expectCollapsedDetail(card: Element | null | undefined, label: string) {
  const disclosure = card?.querySelector(hook.policyDetail)
  expect(disclosure).not.toBeNull()
  expect(disclosure?.querySelector(hook.callTitle)?.textContent).toBe(label)
  expect(disclosure?.querySelector(hook.detailToggle)?.getAttribute("aria-expanded")).toBe("false")
  expect(disclosure?.querySelector(hook.policyDetailText)).toBeNull()
  return disclosure
}

describe("a tool call denied by organisation policy", () => {
  for (const failure of ["policy_denied", "permission_denied"] as const) {
    test(`${failure} says only that the organisation's policy blocked it, and keeps the rule in a collapsed disclosure`, () => {
      const host = mountTurn(organisationDeniedCall(failure, SHELL_RULE), true)
      const blocked = host.querySelector(hook.blockedCall)
      expect(blocked).not.toBeNull()
      expect(blocked?.querySelector(hook.errorTitle)?.textContent).toBe(kit["kit.tool.refusal.organisation"])
      expect(blocked?.querySelector(hook.errorTitle)?.textContent).toBe("Blocked by your organisation's policy")
      expect(blocked?.querySelector(hook.errorText)).toBeNull()
      expect(visibleCardText(blocked)).toBe("Blocked by your organisation's policy")
      expect(blocked?.textContent).not.toContain("rm *")
      expect(blocked?.closest(hook.errorCard)?.getAttribute("data-tone")).toBe("error")
      expect(host.querySelectorAll(hook.callError)).toHaveLength(1)

      const disclosure = expectCollapsedDetail(blocked, kit["kit.tool.refusal.detailLabel"])
      const toggle = disclosure?.querySelector(hook.detailToggle)
      if (!(toggle instanceof HTMLElement)) throw new Error("the policy details disclosure has no toggle")
      toggle.click()
      expect(toggle.getAttribute("aria-expanded")).toBe("true")
      expect(disclosure?.querySelector(hook.policyDetailText)?.textContent).toBe(SHELL_RULE)
    })
  }

  test("shows the plain title alone when the engine sent no detail", () => {
    const host = mountTurn(
      deniedCall({ failure: "policy_denied", errorMessage: ORGANISATION_REFUSAL_TEXT, refusalSource: "organisation" }),
      true,
    )
    const blocked = host.querySelector(hook.blockedCall)
    expect(blocked?.querySelector(hook.errorTitle)?.textContent).toBe(kit["kit.tool.refusal.organisation"])
    expect(blocked?.querySelector(hook.errorText)).toBeNull()
    expect(blocked?.querySelector(hook.policyDetail)).toBeNull()
  })

  test("never shows the message of a stored refusal that has no source", () => {
    for (const failure of ["policy_denied", "permission_denied"] as const) {
      const host = mountTurn(deniedCall({ failure, errorMessage: WEB_POLICY_MESSAGE }), true)
      const blocked = host.querySelector(hook.blockedCall)
      expect(blocked?.querySelector(hook.errorTitle)?.textContent).toBe(kit["kit.tool.refusal.organisation"])
      expect(blocked?.querySelector(hook.errorText)).toBeNull()
      expect(blocked?.querySelector(hook.policyDetail)).toBeNull()
      expect(blocked?.textContent).toBe(kit["kit.tool.refusal.organisation"])
      expect(host.textContent).not.toContain("example.test")
      for (const cleanup of mounted.splice(0)) cleanup()
    }
  })

  test("takes its wording from the active language", () => {
    const host = mountTurn(organisationDeniedCall("policy_denied", WEB_POLICY_MESSAGE), true, "de")
    const blocked = host.querySelector(hook.blockedCall)
    expect(blocked?.querySelector(hook.errorTitle)?.textContent).toBe(kitGerman["kit.tool.refusal.organisation"])
    expectCollapsedDetail(blocked, kitGerman["kit.tool.refusal.detailLabel"])
    expect(blocked?.textContent).not.toContain("Blocked")
    expect(blocked?.textContent).not.toContain("example.test")
  })

  test("shows a hostile detail as capped plain text, never as markup", () => {
    const hostile = `\u001b[31m<img src=x onerror="alert(1)">\u001b[0m\u0007 ${"word ".repeat(2_000)}TAIL`
    const host = mountTurn(organisationDeniedCall("policy_denied", hostile), true)
    const toggle = host.querySelector(`${hook.policyDetail} ${hook.detailToggle}`)
    if (!(toggle instanceof HTMLElement)) throw new Error("the policy details disclosure has no toggle")
    toggle.click()
    const text = host.querySelector(hook.policyDetailText)?.textContent ?? ""
    expect(text.startsWith('<img src=x onerror="alert(1)"> word')).toBe(true)
    expect(text.includes("\u001b")).toBe(false)
    expect(text.includes("TAIL")).toBe(false)
    expect(text.endsWith("…")).toBe(true)
    expect(host.querySelector('img[src="x"]')).toBeNull()
  })
})

describe("a tool call denied by the agent's own rules", () => {
  test("keeps the agent's reason, since it is not organisation policy", () => {
    const host = mountTurn(
      deniedCall({ failure: "permission_denied", errorMessage: AGENT_RULE_MESSAGE, refusalSource: "agent" }),
      true,
    )
    const blocked = host.querySelector(hook.blockedCall)
    expect(blocked?.querySelector(hook.errorTitle)?.textContent).toBe(kit["kit.tool.refusal.policy"])
    expect(blocked?.querySelector(hook.errorText)?.textContent).toBe(`Reason: ${AGENT_RULE_MESSAGE}`)
    expect(blocked?.querySelector(hook.policyDetail)).toBeNull()
  })

  test("keeps the reason of a built in rule in the active language", () => {
    const host = mountTurn(
      deniedCall({ failure: "permission_denied", errorMessage: BUILT_IN_RULE_MESSAGE, refusalSource: "built_in" }),
      true,
      "de",
    )
    const blocked = host.querySelector(hook.blockedCall)
    expect(blocked?.querySelector(hook.errorTitle)?.textContent).toBe(kitGerman["kit.tool.refusal.policy"])
    expect(blocked?.querySelector(hook.errorText)?.textContent).toBe(
      fillTemplate(kitGerman["kit.tool.refusal.reason"], { reason: BUILT_IN_RULE_MESSAGE }),
    )
  })
})

describe("a tool call the user rejected", () => {
  test("shows the person's reason, not the text written for the model", () => {
    const host = mountTurn(
      deniedCall({
        failure: "permission_rejected",
        errorMessage: "The user rejected permission to use this specific tool call with the following feedback: use B",
        feedback: "use B",
      }),
      true,
    )
    const rejected = host.querySelector(hook.rejectedCall)
    expect(rejected?.querySelector(hook.errorTitle)?.textContent).toBe(kit["kit.tool.refusal.rejected"])
    expect(rejected?.querySelector(hook.errorText)?.textContent).toBe("Your reason: use B")
    expect(rejected?.textContent).not.toContain("following feedback")
  })
})

describe("a turn the engine failed on a policy", () => {
  for (const failure of POLICY_FAILURES) {
    test(`shows the ${failure.code} message in the failure card`, () => {
      const host = mountTurn(failedReply(failure), false)
      const cards = [...host.querySelectorAll(`${hook.turn} ${hook.errorTile}`)]
      expect(cards).toHaveLength(1)
      expect(cards[0]?.textContent).toBe(failure.message)
    })
  }

  test("keeps the failure card when the steps are expanded", () => {
    const host = mountTurn(failedReply({ code: "content_policy_blocked", message: CONTENT_POLICY_MESSAGE }), true)
    const cards = [...host.querySelectorAll(`${hook.turn} ${hook.errorTile}`)]
    expect(cards.map((card) => card.textContent)).toEqual([CONTENT_POLICY_MESSAGE])
  })
})
