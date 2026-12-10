import { describe, it, expect } from "bun:test"
import { parseEventData } from "../panel/engine-events"
import { parseHostMessage } from "../panel/protocol"
import { reduce, initialState, type ChatState } from "./store"
import { Toasts } from "./notices"
import { Transcript } from "./message-view"
import { ORGANISATION_REFUSAL_TEXT } from "@ellmgate-ai/sdk/refusal-text"
import { classifyToolDenial } from "./tool-denial"
import approvalRequestedFrame from "../../../../packages/sdk/contract/v1/fixtures/EventFrame.approval.requested.json"
import approvalResolvedFrame from "../../../../packages/sdk/contract/v1/fixtures/EventFrame.approval.resolved.json"
import turnFailedFrame from "../../../../packages/sdk/contract/v1/fixtures/EventFrame.session.turn.failed.json"
import secretDetectedFrame from "../../../../packages/sdk/contract/v1/fixtures/EventFrame.session.secret.detected.json"
import blockChangedFrame from "../../../../packages/sdk/contract/v1/fixtures/EventFrame.message.block.changed.json"
import recordedTurn from "../../../../packages/sdk/contract/v1/fixtures/MessageList.turn.json"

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

function withRole(nodes: RenderedNode[], role: string): RenderedElement[] {
  return elementsOf(nodes).filter((element) => element.props.role === role)
}

function classesOf(nodes: RenderedNode[]): string[] {
  return elementsOf(nodes).flatMap((element) =>
    typeof element.props.class === "string" ? element.props.class.split(" ") : [],
  )
}

function renderToasts(state: ChatState): RenderedNode[] {
  return render(Toasts({ state, onDismiss: () => undefined }))
}

function deliver(state: ChatState, raw: unknown): ChatState {
  const frame = parseEventData(JSON.stringify(raw))
  expect(frame).toBeDefined()
  const message = parseHostMessage({ type: "engine.event.received", frame })
  expect(message?.type).toBe("engine.event.received")
  return message ? reduce(state, { kind: "host", message }) : state
}

function turnFailure(code: string, message: string) {
  return {
    ...turnFailedFrame,
    data: { ...turnFailedFrame.data, error: { code, message, retryable: false } },
  }
}

const recordedToolCall = recordedTurn.data
  .flatMap((message) => message.blocks)
  .find((block) => block.type === "tool_call")

type RefusalExtras = {
  readonly feedback?: string
  readonly refusalSource?: string
  readonly policyDetail?: string
}

function toolCallFailure(failure: string, errorMessage: string, extras: RefusalExtras = {}) {
  if (!recordedToolCall) throw new Error("the recorded turn has no tool call")
  const { progress } = recordedToolCall
  return {
    ...blockChangedFrame,
    data: {
      block: {
        ...recordedToolCall,
        progress: {
          status: "failed",
          input: progress.input,
          errorMessage,
          failure,
          ...extras,
          startedAt: progress.startedAt,
          endedAt: progress.endedAt,
        },
      },
    },
  }
}

const SHELL_RULE = `Your organisation's policy does not allow running commands "rm *".`

function organisationFailure(failure: string, policyDetail?: string) {
  return toolCallFailure(failure, ORGANISATION_REFUSAL_TEXT, {
    refusalSource: "organisation",
    ...(policyDetail === undefined ? {} : { policyDetail }),
  })
}

function withTag(nodes: RenderedNode[], tag: string): RenderedElement[] {
  return elementsOf(nodes).filter((element) => element.tag === tag)
}

function outsideDisclosures(nodes: RenderedNode[]): RenderedNode[] {
  return nodes.flatMap((node) =>
    typeof node === "string"
      ? [node]
      : node.tag === "details"
        ? []
        : [{ ...node, children: outsideDisclosures(node.children) }],
  )
}

function renderCard(state: ChatState): RenderedNode[] {
  return render(Transcript({ messages: state.messages, streaming: false }))
}

function withClass(nodes: RenderedNode[], name: string): RenderedElement[] {
  return elementsOf(nodes).filter(
    (element) => typeof element.props.class === "string" && element.props.class.split(" ").includes(name),
  )
}

const streaming: ChatState = { ...initialState, streaming: true, activeSessionId: turnFailedFrame.data.sessionId }

describe("the panel shows what the engine decided when an admin-console control fires", () => {
  it("an approval request puts the panel in its awaiting-permission state until it is resolved", () => {
    const asked = deliver(streaming, approvalRequestedFrame)
    expect(asked.awaitingPermission).toBe(true)
    expect(asked.streaming).toBe(true)
    expect(asked.error).toBeUndefined()
    expect(deliver(asked, approvalResolvedFrame).awaitingPermission).toBe(false)
  })

  const refusals = [
    [
      "content_policy_blocked",
      "Your organisation's content policy blocked this prompt. Change the prompt and try again.",
    ],
    ["tool_denied", "A tool this turn needed is not allowed."],
    ["dlp_blocked", "Your organisation's data policy blocked this message"],
  ] as const

  for (const [code, engineMessage] of refusals) {
    it(`a ${code} turn failure ends the turn and shows the engine's message as an alert`, () => {
      const next = deliver(streaming, turnFailure(code, engineMessage))
      expect(next.streaming).toBe(false)
      expect(next.error).toBe(engineMessage)
      const alerts = withRole(renderToasts(next), "alert")
      expect(alerts).toHaveLength(1)
      expect(textOf(alerts)).toBe(engineMessage)
    })
  }

  for (const failure of ["policy_denied", "permission_denied"] as const) {
    it(`a ${failure} from the organisation says only that its policy blocked the call, with the rule in a collapsed disclosure`, () => {
      const next = deliver(streaming, organisationFailure(failure, SHELL_RULE))
      const tool = next.messages.flatMap((message) => message.parts).find((part) => part.kind === "tool")?.tool
      expect(tool).toMatchObject({
        name: recordedToolCall?.toolName,
        status: "error",
        failure,
        refusalSource: "organisation",
        policyDetail: SHELL_RULE,
      })
      expect(
        classifyToolDenial({
          failure: tool?.failure,
          feedback: tool?.feedback,
          errorMessage: tool?.error,
          refusalSource: tool?.refusalSource,
          policyDetail: tool?.policyDetail,
        }),
      ).toEqual({ label: "blocked", refusal: "organisation", caption: "blocked by policy", policyDetail: SHELL_RULE })
      const card = renderCard(next)
      expect(classesOf(card)).toContain("eg-tool--blocked")
      expect(classesOf(card)).toContain("eg-chip--blocked")
      expect(classesOf(card)).not.toContain("eg-chip--error")
      expect(textOf(withClass(card, "eg-chip"))).toBe("blocked by policy")
      expect(textOf(withClass(card, "eg-tool-denial"))).toBe("Blocked by your organisation's policy.")
      expect(textOf(outsideDisclosures(card))).not.toContain("rm *")
      const disclosures = withTag(card, "details")
      expect(disclosures).toHaveLength(1)
      const disclosure = disclosures[0]
      expect(disclosure?.props.open).toBeUndefined()
      expect(classesOf(disclosures)).toContain("eg-reasoning")
      expect(textOf(withTag(disclosures, "summary"))).toBe("Policy details")
      expect(textOf(withClass(disclosures, "eg-reasoning-body"))).toBe(SHELL_RULE)
    })
  }

  it("an organisation refusal with no detail shows the plain line and no disclosure", () => {
    const card = renderCard(deliver(streaming, organisationFailure("policy_denied")))
    expect(textOf(withClass(card, "eg-tool-denial"))).toBe("Blocked by your organisation's policy.")
    expect(withTag(card, "details")).toHaveLength(0)
  })

  it("a stored refusal with no source shows only the plain line, never its message", () => {
    for (const failure of ["policy_denied", "permission_denied"] as const) {
      const card = renderCard(deliver(streaming, toolCallFailure(failure, SHELL_RULE)))
      expect(textOf(withClass(card, "eg-chip"))).toBe("blocked by policy")
      expect(textOf(withClass(card, "eg-tool-denial"))).toBe("Blocked by your organisation's policy.")
      expect(withTag(card, "details")).toHaveLength(0)
      expect(textOf(card)).not.toContain("rm *")
    }
  })

  it("a refusal by the agent's own rules keeps its reason", () => {
    const reason = "Blocked by this agent's permissions: edit is not allowed."
    const card = renderCard(
      deliver(streaming, toolCallFailure("permission_denied", reason, { refusalSource: "agent" })),
    )
    expect(textOf(withClass(card, "eg-chip"))).toBe("blocked by policy")
    expect(textOf(withClass(card, "eg-tool-denial"))).toBe(`Reason: ${reason}`)
    expect(withTag(card, "details")).toHaveLength(0)
  })

  it("a tool call the user rejected shows their own reason, not the text written for the model", () => {
    const next = deliver(
      streaming,
      toolCallFailure(
        "permission_rejected",
        "The user rejected permission to use this specific tool call with the following feedback: keep it",
        { feedback: "keep it" },
      ),
    )
    const card = renderCard(next)
    expect(classesOf(card)).toContain("eg-chip--rejected")
    expect(textOf(withClass(card, "eg-chip"))).toBe("rejected by you")
    expect(textOf(withClass(card, "eg-tool-denial"))).toBe("Your reason: keep it")
    expect(textOf(card)).not.toContain("following feedback")
  })

  it("a hostile policy reason is rendered as capped plain text, never as markup", () => {
    const hostile = `\u001b[31m<img src=x onerror="alert(1)">\u001b[0m\u0007 ${"word ".repeat(2_000)}TAIL`
    const card = renderCard(
      deliver(streaming, toolCallFailure("permission_denied", hostile, { refusalSource: "built_in" })),
    )
    const reason = textOf(withClass(card, "eg-tool-denial"))
    expect(reason.startsWith('Reason: <img src=x onerror="alert(1)"> word')).toBe(true)
    expect(reason.includes("\u001b")).toBe(false)
    expect(reason.includes("TAIL")).toBe(false)
    expect(reason.endsWith("…")).toBe(true)
    expect(elementsOf(card).some((element) => element.tag === "img" && element.props.src === "x")).toBe(false)
    expect(
      elementsOf(card).some(
        (element) => "dangerouslySetInnerHTML" in element.props && element.props.class === "eg-tool-denial",
      ),
    ).toBe(false)
  })

  it("a hostile policy detail is rendered as capped plain text, never as markup", () => {
    const hostile = `\u001b[31m<img src=x onerror="alert(1)">\u001b[0m\u0007 ${"word ".repeat(2_000)}TAIL`
    const card = renderCard(deliver(streaming, organisationFailure("policy_denied", hostile)))
    const disclosures = withTag(card, "details")
    const detail = textOf(withClass(disclosures, "eg-reasoning-body"))
    expect(detail.startsWith('<img src=x onerror="alert(1)"> word')).toBe(true)
    expect(detail.includes("\u001b")).toBe(false)
    expect(detail.includes("TAIL")).toBe(false)
    expect(detail.endsWith("…")).toBe(true)
    expect(elementsOf(card).some((element) => element.tag === "img" && element.props.src === "x")).toBe(false)
    expect(elementsOf(disclosures).some((element) => "dangerouslySetInnerHTML" in element.props)).toBe(false)
  })

  it("a turn failure with no message falls back to wording that names the policy", () => {
    const next = deliver(streaming, turnFailure("rate_limited", " "))
    expect(next.error).toBe("Your organisation's rate limit was reached. Wait a minute, then try again.")
    expect(deliver(streaming, turnFailure("turn_failed", "")).error).toBe("The agent reported an error.")
  })

  it("a turn failure message reaches the alert as plain text", () => {
    const next = deliver(streaming, turnFailure("dlp_blocked", "\u001b[2J<b>Blocked</b>\u0007\r\nby policy"))
    expect(next.error).toBe("<b>Blocked</b> by policy")
  })

  it("an ordinary tool error keeps its error chip and text, so blocked comes from the code alone", () => {
    const next = deliver(streaming, toolCallFailure("error", "Your organisation's tool policy failed to run."))
    const card = render(Transcript({ messages: next.messages, streaming: false }))
    expect(classesOf(card)).toContain("eg-chip--error")
    expect(classesOf(card)).not.toContain("eg-chip--blocked")
    expect(textOf(card)).toContain("Your organisation's tool policy failed to run.")
  })

  it("a blocked secret pre-flight shows the not-sent notice as a status, not an alert", () => {
    expect(secretDetectedFrame.data.blocked).toBe(true)
    const next = deliver(streaming, secretDetectedFrame)
    const line = secretDetectedFrame.data.findings[0]?.line
    const expected = `This message was not sent: a possible secret or restricted text was found on line ${line}.`
    expect(next.notice).toBe(expected)
    expect(next.error).toBeUndefined()
    const rendered = renderToasts(next)
    expect(withRole(rendered, "alert")).toHaveLength(0)
    expect(textOf(withRole(rendered, "status"))).toBe(expected)
  })

  it("the same finding without a block only asks the user to check the message", () => {
    const warned = deliver(streaming, {
      ...secretDetectedFrame,
      data: { ...secretDetectedFrame.data, blocked: false },
    })
    expect(warned.notice?.startsWith("Check this message:")).toBe(true)
  })
})
