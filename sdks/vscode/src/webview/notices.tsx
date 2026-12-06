import type { ComponentChildren } from "preact"
import { licenseBlockedText } from "../enterprise/license-blocked-text"
import type { ChatState } from "./store"
import { CircleAlertIcon, InfoIcon, TriangleAlertIcon, XIcon } from "./icons"

type Tone = "warning" | "error" | "info"

function ToneIcon(props: { tone: Tone }) {
  if (props.tone === "error") return <CircleAlertIcon size={15} />
  if (props.tone === "warning") return <TriangleAlertIcon size={15} />
  return <InfoIcon size={15} />
}

function standingText(state: ChatState): string | undefined {
  if (state.licenseBlocked && state.licenseConfirmed && state.blockedReason) {
    return licenseBlockedText(state.blockedReason)
  }
  if (state.connection === "failed") {
    return `Agent unavailable${state.connectionReason ? `: ${state.connectionReason}` : "."}`
  }
  return undefined
}

export function StandingNotice(props: { state: ChatState }) {
  const text = standingText(props.state)
  if (!text) return null
  return (
    <div class="eg-callout" data-tone="warning" role="status">
      <span class="eg-tone-badge">
        <ToneIcon tone="warning" />
      </span>
      <span class="eg-callout-text">{text}</span>
    </div>
  )
}

function Toast(props: { tone: Tone; onDismiss: () => void; children: ComponentChildren }) {
  return (
    <div class="eg-toast" data-tone={props.tone} role={props.tone === "error" ? "alert" : "status"}>
      <span class="eg-tone-badge">
        <ToneIcon tone={props.tone} />
      </span>
      <span class="eg-toast-text">{props.children}</span>
      <button type="button" class="eg-toast-close" onClick={props.onDismiss} title="Dismiss" aria-label="Dismiss">
        <XIcon size={14} />
      </button>
    </div>
  )
}

export function Toasts(props: { state: ChatState; onDismiss: () => void }) {
  if (standingText(props.state)) return null
  const { error, notice } = props.state
  if (!error && !notice) return null
  return (
    <div class="eg-toasts">
      {error ? (
        <Toast tone="error" onDismiss={props.onDismiss}>
          {error}
        </Toast>
      ) : (
        <Toast tone="info" onDismiss={props.onDismiss}>
          {notice}
        </Toast>
      )}
    </div>
  )
}
