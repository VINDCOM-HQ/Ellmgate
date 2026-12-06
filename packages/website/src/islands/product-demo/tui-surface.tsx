import "./tui.css"
import { For, Index, Show, type JSX } from "solid-js"
import { demoIdentity, ENGINE_QUOTA_MESSAGE, surfaceAgent, type DemoTurn } from "@/data/product-demo-scenarios"
import {
  TUI_BRAND_LINE,
  TUI_COMPOSER_PLACEHOLDER,
  TUI_FACE_BUSY,
  TUI_FACE_IDLE,
  TUI_FOOTER_HINT_BUSY,
  TUI_FOOTER_HINT_IDLE,
  TUI_HOME_COMMANDS,
  TUI_HOME_INTRO,
  TUI_HOME_TIP,
  TUI_LIMIT_LABEL,
  TUI_SPINNER,
  TUI_TAGLINE,
} from "@/data/tui-demo-branding"
import { activeLimit, capitalise, Caret, createFollow, toolLabel, type StageProps } from "./shared"

type ToolTurn = Extract<DemoTurn, { kind: "tool" }>
type AssistantBlock = Extract<DemoTurn, { kind: "tool" | "assistant" }>

type TuiMessage =
  | { readonly role: "user"; readonly text: string }
  | { readonly role: "assistant"; readonly blocks: readonly AssistantBlock[]; readonly seconds?: number }

const AGENT_TITLE = `▎ ${capitalise(surfaceAgent.tui)} Agent`

function appendBlock(messages: readonly TuiMessage[], block: AssistantBlock): readonly TuiMessage[] {
  const last = messages.at(-1)
  const seconds = block.kind === "assistant" ? block.seconds : undefined
  if (last?.role === "assistant" && last.seconds === undefined) {
    return [...messages.slice(0, -1), { role: "assistant", blocks: [...last.blocks, block], seconds }]
  }
  return [...messages, { role: "assistant", blocks: [block], seconds }]
}

function tuiMessages(events: readonly DemoTurn[]): readonly TuiMessage[] {
  return events.reduce<readonly TuiMessage[]>((messages, turn) => {
    if (turn.kind === "user") return [...messages, { role: "user", text: turn.text }]
    if (turn.kind === "tool" || turn.kind === "assistant") return appendBlock(messages, turn)
    return messages
  }, [])
}

function tuiContext(tokens: number): { percent: number; cost: string } {
  return {
    percent: Math.max(1, Math.min(99, Math.round((tokens / 200000) * 100))),
    cost: ((tokens / 1000) * 0.006).toFixed(4),
  }
}

function TuiBox(props: {
  title?: string
  tone: "idle" | "focused" | "busy"
  class?: string
  ref?: (node: HTMLElement) => void
  children: JSX.Element
}) {
  return (
    <div ref={props.ref} class={`pd-tui-box pd-tui-box-${props.tone} ${props.class ?? ""}`}>
      <Show when={props.title}>
        <span class="pd-tui-box-title">{props.title}</span>
      </Show>
      {props.children}
    </div>
  )
}

function TuiHeader(props: { busy: boolean }) {
  return (
    <TuiBox tone="idle" class="pd-tui-header">
      <span class="pd-tui-accent">Ellmgate</span>
      <span class="pd-tui-dim">{"  ·  "}</span>
      <span class="pd-tui-agent">{`◆ ${surfaceAgent.tui}`}</span>
      <span class="pd-tui-accent">{`   ${demoIdentity.model.id}`}</span>
      <span
        class={props.busy ? "pd-tui-accent" : "pd-tui-ok"}
      >{`   ${props.busy ? TUI_FACE_BUSY : TUI_FACE_IDLE}`}</span>
    </TuiBox>
  )
}

function TuiHome() {
  return (
    <div class="pd-tui-lines">
      <div> </div>
      <div class="pd-tui-accent">{`  ${TUI_BRAND_LINE}`}</div>
      <div class="pd-tui-dim">{`     ${TUI_TAGLINE}`}</div>
      <div> </div>
      <div class="pd-tui-text">{`  ${TUI_HOME_INTRO}`}</div>
      <div class="pd-tui-dim">
        {"  " + TUI_HOME_COMMANDS.map((entry) => `${entry.key}  ${entry.label}`).join("   ·   ")}
      </div>
      <div> </div>
      <div class="pd-tui-reasoning">{"  \u{1f4a1} " + TUI_HOME_TIP}</div>
    </div>
  )
}

function TuiToolLine(props: { turn: ToolTurn }) {
  const blocked = () => props.turn.outcome === "blocked"
  return (
    <div>
      <span class={blocked() ? "pd-tui-err" : "pd-tui-ok-plain"}>{`  ${blocked() ? "✖" : "✔"} `}</span>
      <span class={`pd-tui-tool ${blocked() ? "pd-tui-struck" : ""}`}>{toolLabel(props.turn.tool)}</span>
      <span class={`pd-tui-dim ${blocked() ? "pd-tui-struck" : ""}`}>{` ${props.turn.target}`}</span>
      <Show when={blocked()}>
        <span class="pd-tui-err">{"   blocked"}</span>
      </Show>
    </div>
  )
}

function TuiBlock(props: { block: AssistantBlock }) {
  return (
    <Show when={props.block.kind === "tool" ? props.block : undefined} fallback={<TuiText block={props.block} />}>
      {(tool) => <TuiToolLine turn={tool()} />}
    </Show>
  )
}

function TuiText(props: { block: AssistantBlock }) {
  return <div class="pd-tui-text">{props.block.kind === "assistant" ? props.block.text : ""}</div>
}

function TuiAssistantBlocks(props: { blocks: readonly AssistantBlock[]; seconds?: number }) {
  return (
    <>
      <div class="pd-tui-agent">{AGENT_TITLE}</div>
      <For each={props.blocks}>{(block) => <TuiBlock block={block} />}</For>
      <Show when={props.seconds}>
        {(seconds) => (
          <div class="pd-tui-dim">{`  ◆ ${surfaceAgent.tui} · ⌘ ${demoIdentity.model.id} · ${seconds().toFixed(1)}s`}</div>
        )}
      </Show>
    </>
  )
}

function TuiMessageView(props: { message: TuiMessage }) {
  return (
    <Show
      when={props.message.role === "assistant" ? props.message : undefined}
      fallback={
        <>
          <div class="pd-tui-user">{"▎ you"}</div>
          <div class="pd-tui-text">{props.message.role === "user" ? props.message.text : ""}</div>
        </>
      }
    >
      {(assistant) => <TuiAssistantBlocks blocks={assistant().blocks} seconds={assistant().seconds} />}
    </Show>
  )
}

function TuiTranscript(props: { events: readonly DemoTurn[]; busy: boolean }) {
  const messages = () => tuiMessages(props.events)
  const awaiting = () => props.busy && messages().at(-1)?.role === "user"
  return (
    <div class="pd-tui-lines">
      <Index each={messages()}>
        {(message, index) => (
          <>
            <Show when={index > 0}>
              <div> </div>
            </Show>
            <TuiMessageView message={message()} />
          </>
        )}
      </Index>
      <Show when={awaiting()}>
        <div> </div>
        <div class="pd-tui-agent">{AGENT_TITLE}</div>
        <div class="pd-tui-dim">{`  ${TUI_SPINNER} thinking…`}</div>
      </Show>
    </div>
  )
}

function TuiFooter(props: { busy: boolean; tokens: number; session: boolean; limited: boolean }) {
  const context = () => tuiContext(props.tokens)
  return (
    <div class="pd-tui-footer">
      <span class="pd-tui-warn">{props.busy ? ` ${TUI_SPINNER} ` : " "}</span>
      <Show when={props.session}>
        <span class="pd-tui-ok">{`  CTX ${context().percent}%`}</span>
        <span class="pd-tui-dim">{` · $${context().cost}`}</span>
      </Show>
      <Show when={props.limited}>
        <span class="pd-tui-err-plain">{`  ${TUI_LIMIT_LABEL}`}</span>
      </Show>
      <span class="pd-tui-dim">{`   ${props.busy ? TUI_FOOTER_HINT_BUSY : TUI_FOOTER_HINT_IDLE}`}</span>
    </div>
  )
}

export function TuiSurface(props: StageProps) {
  const session = () => props.phase === "session"
  const limited = () => activeLimit(props.events) !== undefined
  const transcriptTitle = () => (session() ? ` transcript · ${demoIdentity.sessionId} ` : " start ")
  const follow = createFollow(() => [props.events, props.busy])
  const composerTitle = () => (props.busy ? ` ${TUI_SPINNER} thinking… ` : ` ${surfaceAgent.tui} `)
  return (
    <div class="pd-window pd-tui">
      <TuiHeader busy={props.busy} />
      <Show when={limited()}>
        <div class="pd-tui-toast pd-enter" role="alert">
          {` ${ENGINE_QUOTA_MESSAGE} `}
        </div>
      </Show>
      <TuiBox title={transcriptTitle()} tone={props.busy ? "busy" : "idle"} class="pd-tui-transcript" ref={follow}>
        <Show when={session()} fallback={<TuiHome />}>
          <TuiTranscript events={props.events} busy={props.busy} />
        </Show>
      </TuiBox>
      <TuiBox title={composerTitle()} tone="focused" class="pd-tui-composer">
        <Show when={props.typing} fallback={<span class="pd-tui-dim">{TUI_COMPOSER_PLACEHOLDER}</span>}>
          <span class="pd-tui-text">{props.typing}</span>
        </Show>
        <Caret show={props.isTyping} class="pd-caret-tui" />
      </TuiBox>
      <TuiFooter busy={props.busy} tokens={props.tokens} session={session()} limited={limited()} />
    </div>
  )
}
