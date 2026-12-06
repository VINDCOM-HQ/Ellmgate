import type { SessionSummary } from "../panel/protocol"
import { post } from "./vscode-api"
import type { ChatState, ConnectionState } from "./store"
import { logoMark } from "./logo"
import { ChevronDownIcon, PlusIcon } from "./icons"

const CONNECTION_LABELS: Readonly<Record<ConnectionState, string>> = {
  ready: "Connected",
  starting: "Starting",
  restarting: "Reconnecting",
  failed: "Disconnected",
  idle: "Idle",
}

function StatusDot(props: { connection: ConnectionState }) {
  const label = CONNECTION_LABELS[props.connection]
  return <span class={`eg-dot eg-dot--${props.connection}`} title={label} role="img" aria-label={label} />
}

function SessionPicker(props: { sessions: SessionSummary[]; activeId?: string }) {
  if (props.sessions.length === 0) return <span class="eg-session-placeholder">New chat</span>
  const onChange = (event: Event) => {
    const value = (event.target as HTMLSelectElement).value
    if (value) post({ type: "selectSession", sessionId: value })
  }
  return (
    <span class="eg-select eg-select--session">
      <select
        class="eg-select-control"
        value={props.activeId ?? ""}
        onChange={onChange}
        title="Switch session"
        aria-label="Session"
      >
        <option value="" disabled>
          New chat
        </option>
        {props.sessions.map((session) => (
          <option key={session.id} value={session.id}>
            {session.title}
          </option>
        ))}
      </select>
      <ChevronDownIcon size={12} />
    </span>
  )
}

export function Header(props: { state: ChatState }) {
  const { state } = props
  return (
    <header class="eg-header">
      <span class="eg-brand">
        <img class="eg-brand-logo" src={logoMark} alt="Ellmgate" draggable={false} />
        <StatusDot connection={state.connection} />
      </span>
      <SessionPicker sessions={state.sessions} activeId={state.activeSessionId} />
      <span class="eg-mode">{state.mode}</span>
      <button
        type="button"
        class="eg-icon-btn"
        title="New session"
        aria-label="New session"
        onClick={() => post({ type: "newSession" })}
      >
        <PlusIcon size={15} />
      </button>
    </header>
  )
}
