import type { SessionSummary } from "../panel/protocol"
import type { OpenedSession } from "../panel/protocol-harness"
import { post } from "./vscode-api"
import type { ChatState, ConnectionState } from "./store"
import { logoMark } from "./logo"
import { ArrowLeftIcon, BookIcon, ChevronDownIcon, PlusIcon } from "./icons"
import { CostChip } from "./cost-view"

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

const UNNAMED_PARENT = "the parent chat"

function SubSession(props: { opened: OpenedSession & { parentId: string }; sessions: SessionSummary[] }) {
  const { opened } = props
  const parent = opened.parentTitle ?? props.sessions.find((session) => session.id === opened.parentId)?.title ?? UNNAMED_PARENT
  return (
    <span class="eg-subsession">
      <button
        type="button"
        class="eg-icon-btn"
        title={`Back to ${parent}`}
        aria-label={`Back to ${parent}`}
        onClick={() => post({ type: "selectSession", sessionId: opened.parentId })}
      >
        <ArrowLeftIcon size={15} />
      </button>
      <span class="eg-subsession-text">
        <span class="eg-subsession-title" title={opened.title}>{opened.title}</span>
        <span class="eg-subsession-parent">Sub-agent of {parent}</span>
      </span>
    </span>
  )
}

function openSubSession(state: ChatState): (OpenedSession & { parentId: string }) | undefined {
  const opened = state.openedSession
  if (!opened?.parentId || opened.id !== state.activeSessionId) return undefined
  return { ...opened, parentId: opened.parentId }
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

function SessionSlot(props: { state: ChatState }) {
  const sub = openSubSession(props.state)
  if (sub) return <SubSession opened={sub} sessions={props.state.sessions} />
  return <SessionPicker sessions={props.state.sessions} activeId={props.state.activeSessionId} />
}

export function Header(props: { state: ChatState; onToggleLessons: () => void }) {
  const { state } = props
  return (
    <header class="eg-header">
      <span class="eg-brand">
        <img class="eg-brand-logo" src={logoMark} alt="Ellmgate" draggable={false} />
        <StatusDot connection={state.connection} />
      </span>
      <SessionSlot state={state} />
      <span class="eg-mode" data-edition={state.mode}>
        {state.mode}
      </span>
      <CostChip usage={state.usage} />
      <button
        type="button"
        class="eg-icon-btn"
        title="Lessons"
        aria-label="Lessons"
        aria-pressed={state.lessonsOpen}
        onClick={props.onToggleLessons}
      >
        <BookIcon size={15} />
      </button>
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
