import { agentColorOf, type AgentSummary, type ContextRef, type PromptAttachment } from "../panel/protocol"
import { hasUnsupportedAttachments, ownQuestionWaits, selectedFileInput, type ChatState } from "./store"
import { MODEL_ATTACHMENT_MESSAGE } from "../panel/attachment-rules"
import { improveOffered } from "./harness-store"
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
  onImprove: () => void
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

function AttachButton(props: { onAttach: () => void; disabled: boolean; textOnly: boolean }) {
  const label = props.textOnly ? "Attach text files" : "Attach files"
  return (
    <button
      type="button"
      class="eg-attach"
      onClick={props.onAttach}
      disabled={props.disabled}
      title={label}
      aria-label={label}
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
  const color = agentColorOf(props.agents.find((a) => a.name === props.selected)?.color)
  return (
    <span class={color ? "eg-select eg-select--chip eg-select--agent" : "eg-select eg-select--chip"}>
      {color ? <span class="eg-agent-dot" style={{ backgroundColor: color }} aria-hidden="true" /> : null}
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

function sendDisabled(props: ComposerProps): boolean {
  return (props.input.trim().length === 0 && props.state.attachments.length === 0) || props.state.transcriptFailed ||
    ownQuestionWaits(props.state) || (!props.isShellMode && hasUnsupportedAttachments(props.state))
}

function ImproveButton(props: ComposerProps) {
  if (props.isShellMode || props.state.streaming || !improveOffered(props.state)) return null
  return (
    <button
      type="button"
      class="eg-improve"
      onClick={props.onImprove}
      disabled={sendDisabled(props)}
      title="Send through the improvement loop, where your organisation offers it for this agent"
    >
      Improve
    </button>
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
      disabled={sendDisabled(props)}
    >
      {props.isShellMode ? <ChevronRightIcon size={17} /> : <ArrowUpIcon size={17} />}
    </button>
  )
}

export function Composer(props: ComposerProps) {
  const { state } = props
  const fileInput = selectedFileInput(state)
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
        {!props.isShellMode && hasUnsupportedAttachments(state) ? (
          <div class="eg-pills" role="status">{MODEL_ATTACHMENT_MESSAGE}</div>
        ) : null}
        <div class="eg-composer-foot">
          {props.isShellMode ? (
            <span class="eg-shell-badge">Shell · Enter to run</span>
          ) : (
            <span class="eg-composer-tools">
              <AttachButton
                onAttach={props.onAttach}
                disabled={state.streaming || state.transcriptFailed}
                textOnly={!fileInput?.image && !fileInput?.pdf}
              />
              {state.agents.length > 0 ? (
                <AgentPicker agents={state.agents} selected={state.selectedAgent} onSelect={props.onSelectAgent} />
              ) : null}
            </span>
          )}
          <span class="eg-composer-send">
            <ImproveButton {...props} />
            <SendButton {...props} />
          </span>
        </div>
      </div>
    </div>
  )
}
