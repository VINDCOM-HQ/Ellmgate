import "./vscode-chat.css"
import { For, Index, Show } from "solid-js"
import { ENGINE_QUOTA_MESSAGE, sessionTitles, surfaceAgent, type DemoTurn } from "@/data/product-demo-scenarios"
import {
  VSCODE_CHIP,
  VSCODE_CONNECTED,
  VSCODE_HERO,
  VSCODE_HINT_COMMAND,
  VSCODE_HINT_LEAD,
  VSCODE_HINT_TAIL,
  VSCODE_MODE,
  VSCODE_NEW_CHAT,
  VSCODE_PLACEHOLDER,
} from "@/data/vscode-demo-branding"
import { activeLimit, awaitingReply, Caret, createFollow, Icon, MARK_SRC, type StageProps } from "./shared"

type AgentPart = Extract<DemoTurn, { kind: "tool" | "assistant" }>

type VsMessage =
  | { readonly role: "user"; readonly text: string }
  | { readonly role: "assistant"; readonly parts: readonly AgentPart[] }

function vsMessages(events: readonly DemoTurn[]): readonly VsMessage[] {
  return events.reduce<readonly VsMessage[]>((messages, turn) => {
    if (turn.kind === "user") return [...messages, { role: "user", text: turn.text }]
    if (turn.kind !== "tool" && turn.kind !== "assistant") return messages
    const last = messages.at(-1)
    if (last?.role === "assistant")
      return [...messages.slice(0, -1), { role: "assistant", parts: [...last.parts, turn] }]
    return [...messages, { role: "assistant", parts: [turn] }]
  }, [])
}

function VsHeader(props: { session: boolean }) {
  return (
    <div class="pd-vs-header">
      <span class="pd-vs-brand">
        <img class="pd-vs-brand-logo" src={MARK_SRC} alt="" width={18} height={18} />
        <span class="pd-vs-status-dot" title={VSCODE_CONNECTED} role="img" aria-label={VSCODE_CONNECTED} />
      </span>
      <Show when={props.session} fallback={<span class="pd-vs-session-placeholder">{VSCODE_NEW_CHAT}</span>}>
        <span class="pd-vs-session">
          <span class="pd-vs-session-text">{sessionTitles.vscode[0]}</span>
          <Icon name="chevron-down" size={12} />
        </span>
      </Show>
      <span class="pd-vs-mode">{VSCODE_MODE}</span>
      <span class="pd-vs-icon-btn" aria-hidden="true">
        <Icon name="plus" size={15} />
      </span>
    </div>
  )
}

function VsToolCard(props: { tool: Extract<DemoTurn, { kind: "tool" }> }) {
  const blocked = () => props.tool.outcome === "blocked"
  return (
    <div class={`pd-vs-tool pd-enter ${blocked() ? "pd-vs-tool-blocked" : ""}`}>
      <div class="pd-vs-tool-head">
        <span class="pd-vs-tool-glyph">
          <Icon name="chevron-right" size={14} />
        </span>
        <span class="pd-vs-tool-name">{props.tool.tool}</span>
        <span class={`pd-vs-chip ${blocked() ? "pd-vs-chip-blocked" : "pd-vs-chip-done"}`}>
          {blocked() ? VSCODE_CHIP.blocked : VSCODE_CHIP.succeeded}
        </span>
      </div>
      <div class="pd-vs-tool-title">{props.tool.target}</div>
    </div>
  )
}

function VsAgentPart(props: { part: AgentPart }) {
  return (
    <Show
      when={props.part.kind === "tool" ? props.part : undefined}
      fallback={<div class="pd-vs-markdown pd-enter">{props.part.kind === "assistant" ? props.part.text : ""}</div>}
    >
      {(tool) => <VsToolCard tool={tool()} />}
    </Show>
  )
}

function TypingDots() {
  return (
    <div class="pd-vs-typing" aria-hidden="true">
      <span />
      <span />
      <span />
    </div>
  )
}

function VsMessageRow(props: { message: VsMessage }) {
  return (
    <Show
      when={props.message.role === "assistant" ? props.message : undefined}
      fallback={
        <div class="pd-vs-row pd-vs-row-user pd-enter">
          <div class="pd-vs-bubble">{props.message.role === "user" ? props.message.text : ""}</div>
        </div>
      }
    >
      {(assistant) => (
        <div class="pd-vs-row pd-vs-row-assistant">
          <img class="pd-vs-agent-logo" src={MARK_SRC} alt="" width={22} height={22} />
          <div class="pd-vs-agent-body">
            <For each={assistant().parts}>{(part) => <VsAgentPart part={part} />}</For>
          </div>
        </div>
      )}
    </Show>
  )
}

function VsTranscript(props: StageProps) {
  return (
    <div class="pd-vs-transcript">
      <Index each={vsMessages(props.events)}>{(message) => <VsMessageRow message={message()} />}</Index>
      <Show when={awaitingReply(props)}>
        <div class="pd-vs-row pd-vs-row-assistant">
          <img class="pd-vs-agent-logo pd-vs-pulse" src={MARK_SRC} alt="" width={22} height={22} />
          <div class="pd-vs-agent-body">
            <TypingDots />
          </div>
        </div>
      </Show>
    </div>
  )
}

function VsStartHero() {
  return (
    <div class="pd-vs-start-hero">
      <img class="pd-vs-start-logo" src={MARK_SRC} alt="" width={40} height={40} />
      <p class="pd-vs-start-title">{VSCODE_HERO}</p>
      <p class="pd-vs-start-hint">
        {`${VSCODE_HINT_LEAD} `}
        <kbd>{VSCODE_HINT_COMMAND}</kbd>
        {VSCODE_HINT_TAIL}
      </p>
    </div>
  )
}

function VsComposer(props: Pick<StageProps, "typing" | "isTyping" | "busy">) {
  return (
    <div class="pd-vs-composer">
      <div class="pd-vs-composer-card">
        <div class="pd-vs-input">
          <Show when={props.typing} fallback={<span class="pd-vs-placeholder">{VSCODE_PLACEHOLDER}</span>}>
            <span>{props.typing}</span>
            <Caret show={props.isTyping} class="pd-caret-vs" />
          </Show>
        </div>
        <div class="pd-vs-composer-foot">
          <span class="pd-vs-agent-chip">
            {surfaceAgent.vscode}
            <Icon name="chevron-down" size={12} />
          </span>
          <Show
            when={props.busy}
            fallback={
              <span class={`pd-vs-send ${props.typing.trim() ? "" : "pd-vs-send-disabled"}`} aria-hidden="true">
                <Icon name="arrow-up" size={17} />
              </span>
            }
          >
            <span class="pd-vs-send pd-vs-send-stop" aria-hidden="true">
              <Icon name="square" size={13} />
            </span>
          </Show>
        </div>
      </div>
    </div>
  )
}

function VsToast() {
  return (
    <div class="pd-vs-toasts">
      <div class="pd-vs-toast pd-enter" role="alert">
        <span class="pd-vs-tone-badge">
          <Icon name="circle-alert" size={15} />
        </span>
        <span class="pd-vs-toast-text">{ENGINE_QUOTA_MESSAGE}</span>
        <span class="pd-vs-toast-close" aria-hidden="true">
          <Icon name="x" size={14} />
        </span>
      </div>
    </div>
  )
}

export function VscodeChatView(props: StageProps) {
  const starting = () => props.phase === "home"
  const follow = createFollow(() => [props.events, props.busy])
  return (
    <div class="pd-vs-app">
      <VsHeader session={!starting()} />
      <div class={`pd-vs-main ${starting() ? "pd-vs-main-start" : ""}`}>
        <Show when={activeLimit(props.events)}>
          <VsToast />
        </Show>
        <div class="pd-vs-scroll" ref={follow}>
          <Show when={!starting()} fallback={<VsStartHero />}>
            <VsTranscript {...props} />
          </Show>
        </div>
        <VsComposer typing={props.typing} isTyping={props.isTyping} busy={props.busy} />
      </div>
    </div>
  )
}
