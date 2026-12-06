import { toolRefusalOf, type ToolRefusalKind } from "@ellmgate-ai/sdk/refusal-text"
import type { ToolStateFailure } from "../tool-state"
import { Show } from "solid-js"
import { Card } from "../../layout/card"
import { Icon } from "../../display/icon"
import { type KitStringKey, type KitStrings, useKitStrings } from "../../../providers/kit-strings"

export type ToolDeniedLabel = "blocked" | "rejected"

export type ToolDeniedView = {
  kind: "denied"
  label: ToolDeniedLabel
  refusal: ToolRefusalKind
  reason?: string
}

export type ToolErrorView =
  | ToolDeniedView
  | { kind: "titled"; title: string; message: string }
  | { kind: "plain"; message: string }

const SHORT_TITLE = 30

const TITLE_KEYS: Readonly<Record<ToolRefusalKind, KitStringKey>> = {
  policy: "kit.tool.refusal.policy",
  rejected: "kit.tool.refusal.rejected",
  dismissed: "kit.tool.refusal.dismissed",
}

const REASON_KEYS: Readonly<Record<ToolRefusalKind, KitStringKey | undefined>> = {
  policy: "kit.tool.refusal.reason",
  rejected: "kit.tool.refusal.yourReason",
  dismissed: undefined,
}

export function describeToolError(error: ToolStateFailure): ToolErrorView {
  const refusal = toolRefusalOf({ failure: error.failure, errorMessage: error.message, feedback: error.feedback })
  if (refusal) {
    const label: ToolDeniedLabel = refusal.kind === "rejected" ? "rejected" : "blocked"
    const view: ToolDeniedView = { kind: "denied", label, refusal: refusal.kind }
    return refusal.reason === undefined ? view : { ...view, reason: refusal.reason }
  }
  const message = error.message.replace("Error: ", "")
  const [head = "", ...tail] = message.split(": ")
  if (head && head.length < SHORT_TITLE) return { kind: "titled", title: head, message: tail.join(": ") }
  return { kind: "plain", message }
}

export function deniedText(view: ToolDeniedView, strings: KitStrings): { title: string; detail: string } {
  const reasonKey = REASON_KEYS[view.refusal]
  const detail = reasonKey && view.reason !== undefined ? strings.t(reasonKey, { reason: view.reason }) : ""
  return { title: strings.t(TITLE_KEYS[view.refusal]), detail }
}

export function ToolError(props: { error: ToolStateFailure }) {
  const strings = useKitStrings()
  const view = () => describeToolError(props.error)
  const shown = () => {
    const current = view()
    if (current.kind === "denied") return { ...deniedText(current, strings), denied: current.label }
    if (current.kind === "titled") return { title: current.title, detail: current.message, denied: undefined }
    return { title: undefined, detail: current.message, denied: undefined }
  }
  const heading = () => shown().title
  return (
    <Card tone="error">
      <div data-component="call-error" data-denied={shown().denied}>
        <Icon name="circle-ban-sign" size="sm" />
        <Show when={heading()} fallback={<span data-slot="part-error-text">{shown().detail}</span>}>
          {(title) => (
            <div data-slot="part-error-body">
              <div data-slot="part-error-title">{title()}</div>
              <Show when={shown().detail}>
                <span data-slot="part-error-text">{shown().detail}</span>
              </Show>
            </div>
          )}
        </Show>
      </div>
    </Card>
  )
}
