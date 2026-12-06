import { afterEach, describe, expect, test } from "bun:test"
import type { JSX } from "solid-js"
import { createStore } from "solid-js/store"
import { render } from "solid-js/web"
import type { ApprovalDecision, EventFrame, MessageBlock, SessionMessage, TurnError } from "@ellmgate-ai/sdk"
import { zApprovalRequestList, zEventFrame, zMessageList } from "@ellmgate-ai/sdk/engine-zod"
import { recordedExchange } from "@ellmgate-ai/sdk/testing"
import { ChatTurn } from "@ellmgate-ai/ui/chat/turn"
import { strings as kit } from "@ellmgate-ai/ui/locales/en"
import { strings as kitGerman } from "@ellmgate-ai/ui/locales/de"
import { fillTemplate, KitStringsProvider, type KitStringParams } from "@ellmgate-ai/ui/providers/kit-strings"
import { SessionDataProvider } from "@ellmgate-ai/ui/providers/session-data"
import { dict as desktop } from "@/i18n/en"
import { applyDirectoryEvent } from "@/context/workspace/store/event-reducer"
import { createDirectoryState } from "@/context/workspace/store/directory-state"
import { SessionPromptDock } from "./session-prompt-dock"

const WORKSPACE = "/home/dev/projects/atlas"
const DENIED_BLOCK_ID = "bk_01jcz8k3m5n6p7q8r9s0t00010"
const CONTENT_POLICY_MESSAGE = "Your organisation's content policy blocked this prompt."
const TOOL_DENIED_MESSAGE = "A tool this turn needed is not allowed."
const WEB_POLICY_MESSAGE =
  "This organisation's web access policy does not permit example.test. Do not try to reach it another way."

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
  turn: '[data-component="turn"]',
  errorTile: '[data-component="tile"][data-tone="error"]',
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

const policyDeniedCall = () => deniedCall({ failure: "policy_denied", errorMessage: WEB_POLICY_MESSAGE })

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

describe("an engine approval request", () => {
  function mountDock() {
    const engine = engineDirectory()
    const approval = recordedApproval()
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
        onDecide={(decision) => decisions.push(decision)}
        inputRef={() => undefined}
        startInWorktree=""
        onWorktreeChoiceCleared={() => undefined}
        onSubmit={() => undefined}
        setPromptDockRef={() => undefined}
      />
    ))
    return { host, approval, decisions }
  }

  test("renders the permission frame with the approval title, permission and patterns", () => {
    const { host, approval } = mountDock()
    const card = host.querySelector(hook.permissionFrame)
    expect(card).not.toBeNull()
    expect(card?.querySelector(hook.callTitle)?.textContent).toBe(desktop["attention.approval.title"])
    expect(card?.querySelector(hook.callSubtitle)?.textContent).toBe(approval.permission)
    expect(card?.textContent).toContain("git push")
    expect(host.querySelector(hook.composer)).toBeNull()
  })

  test("offers the engine's decisions and reports the one the user picks", () => {
    const { host, decisions } = mountDock()
    const buttons = [...(host.querySelector(hook.approvalActions)?.querySelectorAll("button") ?? [])]
    expect(buttons.map((button) => button.textContent)).toEqual([
      kit["kit.permit.deny"],
      kit["kit.permit.denyWhy"],
      kit["kit.permit.always"],
      kit["kit.permit.once"],
    ])
    buttons.find((button) => button.textContent === kit["kit.permit.once"])?.click()
    expect(decisions).toEqual(["allow_once"])
  })
})

describe("a tool call denied by policy", () => {
  test("renders as blocked by policy in the turn's steps, with the engine's reason", () => {
    const host = mountTurn(policyDeniedCall(), true)
    const blocked = host.querySelector(hook.blockedCall)
    expect(blocked).not.toBeNull()
    expect(blocked?.querySelector(hook.errorTitle)?.textContent).toBe(kit["kit.tool.refusal.policy"])
    expect(blocked?.querySelector(hook.errorTitle)?.textContent).toBe("Blocked by policy")
    expect(blocked?.querySelector(hook.errorText)?.textContent).toBe(`Reason: ${WEB_POLICY_MESSAGE}`)
    expect(host.querySelectorAll(hook.callError)).toHaveLength(1)
  })

  test("takes its wording from the active language", () => {
    const host = mountTurn(policyDeniedCall(), true, "de")
    const blocked = host.querySelector(hook.blockedCall)
    expect(blocked?.querySelector(hook.errorTitle)?.textContent).toBe(kitGerman["kit.tool.refusal.policy"])
    expect(blocked?.querySelector(hook.errorText)?.textContent).toBe(
      fillTemplate(kitGerman["kit.tool.refusal.reason"], { reason: WEB_POLICY_MESSAGE }),
    )
    expect(blocked?.textContent).not.toContain("Blocked")
  })

  test("shows a hostile reason as capped plain text, never as markup", () => {
    const hostile = `\u001b[31m<img src=x onerror="alert(1)">\u001b[0m\u0007 ${"word ".repeat(2_000)}TAIL`
    const host = mountTurn(deniedCall({ failure: "policy_denied", errorMessage: hostile }), true)
    const text = host.querySelector(`${hook.blockedCall} ${hook.errorText}`)?.textContent ?? ""
    expect(text.startsWith('Reason: <img src=x onerror="alert(1)"> word')).toBe(true)
    expect(text.includes("\u001b")).toBe(false)
    expect(text.includes("TAIL")).toBe(false)
    expect(text.endsWith("…")).toBe(true)
    expect(host.querySelector('img[src="x"]')).toBeNull()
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
