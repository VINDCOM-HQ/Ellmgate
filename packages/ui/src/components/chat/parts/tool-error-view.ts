import { toolRefusalOf, type ToolRefusalKind } from "@ellmgate-ai/sdk/refusal-text"
import type { ToolStateFailure } from "../tool-state"
import type { KitStringKey, KitStrings } from "../../../providers/kit-strings"

export type ToolDeniedLabel = "blocked" | "rejected"

export type ToolDeniedView = {
  kind: "denied"
  label: ToolDeniedLabel
  refusal: ToolRefusalKind
  reason?: string
  policyDetail?: string
}

export type ToolErrorView =
  | ToolDeniedView
  | { kind: "titled"; title: string; message: string }
  | { kind: "plain"; message: string }

export type ToolDeniedText = {
  title: string
  detail: string
  policyDetail?: string
}

export type ShownToolError = {
  title?: string
  detail: string
  denied?: ToolDeniedLabel
  policyDetail?: string
}

const SHORT_TITLE = 30

const TITLE_KEYS: Readonly<Record<ToolRefusalKind, KitStringKey>> = {
  organisation: "kit.tool.refusal.organisation",
  policy: "kit.tool.refusal.policy",
  rejected: "kit.tool.refusal.rejected",
  dismissed: "kit.tool.refusal.dismissed",
}

const REASON_KEYS: Readonly<Record<ToolRefusalKind, KitStringKey | undefined>> = {
  organisation: undefined,
  policy: "kit.tool.refusal.reason",
  rejected: "kit.tool.refusal.yourReason",
  dismissed: undefined,
}

function deniedView(error: ToolStateFailure): ToolDeniedView | undefined {
  const refusal = toolRefusalOf({
    failure: error.failure,
    errorMessage: error.message,
    feedback: error.feedback,
    refusalSource: error.refusalSource,
    policyDetail: error.policyDetail,
  })
  if (!refusal) return undefined
  const label: ToolDeniedLabel = refusal.kind === "rejected" ? "rejected" : "blocked"
  return {
    kind: "denied",
    label,
    refusal: refusal.kind,
    ...(refusal.reason === undefined ? {} : { reason: refusal.reason }),
    ...(refusal.detail === undefined ? {} : { policyDetail: refusal.detail }),
  }
}

export function describeToolError(error: ToolStateFailure): ToolErrorView {
  const denied = deniedView(error)
  if (denied) return denied
  const message = error.message.replace("Error: ", "")
  const [head = "", ...tail] = message.split(": ")
  if (head && head.length < SHORT_TITLE) return { kind: "titled", title: head, message: tail.join(": ") }
  return { kind: "plain", message }
}

export function deniedText(view: ToolDeniedView, strings: KitStrings): ToolDeniedText {
  const reasonKey = REASON_KEYS[view.refusal]
  const detail = reasonKey && view.reason !== undefined ? strings.t(reasonKey, { reason: view.reason }) : ""
  const text = { title: strings.t(TITLE_KEYS[view.refusal]), detail }
  return view.refusal === "organisation" && view.policyDetail !== undefined
    ? { ...text, policyDetail: view.policyDetail }
    : text
}

export function shownToolError(view: ToolErrorView, strings: KitStrings): ShownToolError {
  if (view.kind === "denied") return { ...deniedText(view, strings), denied: view.label }
  if (view.kind === "titled") return { title: view.title, detail: view.message }
  return { detail: view.message }
}
