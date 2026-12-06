import type { AgentSummary, ContextRef, PromptAttachment } from "../panel/protocol"
import type { ChatState } from "./store"
import {
  ArrowDownIcon,
  ArrowUpIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  PaperclipIcon,
  SquareIcon,
  XIcon,
} from "./icons"

export type ComposerProps = {
  input: string
  state: ChatState
  isShellMode: boolean
  showJump: boolean
  onJump: () => void
  onInput: (value: string) => void
  onKeyDown: (event: KeyboardEvent) => void
  onSend: () => void
  onStop: () => void
  onRemoveContext: (index: number) => void
  onSelectAgent: (agent: string) => void
  onAttach: () => void
  onRemoveAttachment: (index: number) => void
  onDropFiles: (event: DragEvent) => void
}

function contextLabel(ref: ContextRef): string {
  if (!ref.startLine) return ref.path
  const end = ref.endLine && ref.endLine !== ref.startLine ? `-${ref.endLine}` : ""
  return `${ref.path}:${ref.startLine}${end}`
}

function ContextPills(props: { context: ContextRef[]; onRemove: (index: number) => void }) {
  if (props.context.length === 0) return null
  return (
    <div class="eg-pills">
      {props.context.map((ref, index) => (
        <span class="eg-pill" key={`${ref.path}:${index}`}>
          <span class="eg-pill-text">{contextLabel(ref)}</span>
          <button
            type="button"
            class="eg-pill-x"
            onClick={() => props.onRemove(index)}
            title="Remove"
            aria-label="Remove"
          >
            <XIcon size={12} />
          </button>
        </span>
      ))}
    </div>
  )
}

export function sizeLabel(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

function AttachmentPills(props: { attachments: PromptAttachment[]; onRemove: (index: number) => void }) {
  if (props.attachments.length === 0) return null
  return (
    <div class="eg-pills" aria-label="Attachments">
      {props.attachments.map((attachment, index) => (
        <span class="eg-pill" key={`${attachment.fileName}:${index}`} title={attachment.mediaType}>
          <PaperclipIcon size={12} />
          <span class="eg-pill-text">
            {attachment.fileName} ({sizeLabel(attachment.size)})
          </span>
          <button
            type="button"
            class="eg-pill-x"
            onClick={() => props.onRemove(index)}
            title={`Remove ${attachment.fileName}`}
            aria-label={`Remove ${attachment.fileName}`}
          >
            <XIcon size={12} />
          </button>
        </span>
      ))}
    </div>
  )
}

function AttachButton(props: { onAttach: () => void; disabled: boolean }) {
  return (
    <button
      type="button"
      class="eg-attach"
      onClick={props.onAttach}
      disabled={props.disabled}
      title="Attach files"
      aria-label="Attach files"
    >
      <PaperclipIcon size={15} />
    </button>
  )
}

function AgentPicker(props: { agents: AgentSummary[]; selected?: string; onSelect: (agent: string) => void }) {
  const onChange = (event: Event) => {
    const value = (event.target as HTMLSelectElement).value
    if (value) props.onSelect(value)
  }
  return (
    <span class="eg-select eg-select--chip">
      <select
        class="eg-select-control"
        value={props.selected ?? ""}
        onChange={onChange}
        aria-label="Agent"
        title={props.agents.find((a) => a.name === props.selected)?.description ?? "Choose the agent"}
      >
        {props.agents.map((agent) => (
          <option key={agent.name} value={agent.name}>
            {agent.name}
          </option>
        ))}
      </select>
      <ChevronDownIcon size={12} />
    </span>
  )
}

function SendButton(props: ComposerProps) {
  if (props.state.streaming) {
    return (
      <button type="button" class="eg-send eg-send--stop" onClick={props.onStop} title="Stop" aria-label="Stop">
        <SquareIcon size={13} />
      </button>
    )
  }
  const label = props.isShellMode ? "Run" : "Send"
  return (
    <button
      type="button"
      class="eg-send"
      onClick={props.onSend}
      title={label}
      aria-label={label}
      disabled={
        (props.input.trim().length === 0 && props.state.attachments.length === 0) || props.state.transcriptFailed
      }
    >
      {props.isShellMode ? <ChevronRightIcon size={17} /> : <ArrowUpIcon size={17} />}
    </button>
  )
}

export function Composer(props: ComposerProps) {
  const { state } = props
  return (
    <div class="eg-composer">
      {props.showJump ? (
        <button type="button" class="eg-jump" onClick={props.onJump} title="Jump to latest" aria-label="Jump to latest">
          <ArrowDownIcon size={14} />
        </button>
      ) : null}
      <div
        class={`eg-composer-card${props.isShellMode ? " eg-composer-card--shell" : ""}`}
        onDragOver={(event) => event.preventDefault()}
        onDrop={props.onDropFiles}
      >
        <ContextPills context={state.context} onRemove={props.onRemoveContext} />
        <AttachmentPills attachments={state.attachments} onRemove={props.onRemoveAttachment} />
        <textarea
          class="eg-input"
          rows={2}
          aria-label="Message"
          placeholder={props.isShellMode ? "echo hello" : "Ask Ellmgate anything, or type ! for a shell command"}
          value={props.input}
          onInput={(event) => props.onInput((event.target as HTMLTextAreaElement).value)}
          onKeyDown={props.onKeyDown}
        />
        <div class="eg-composer-foot">
          {props.isShellMode ? (
            <span class="eg-shell-badge">Shell · Enter to run</span>
          ) : (
            <span class="eg-composer-tools">
              <AttachButton onAttach={props.onAttach} disabled={state.streaming || state.transcriptFailed} />
              {state.agents.length > 0 ? (
                <AgentPicker agents={state.agents} selected={state.selectedAgent} onSelect={props.onSelectAgent} />
              ) : null}
            </span>
          )}
          <SendButton {...props} />
        </div>
      </div>
    </div>
  )
}
