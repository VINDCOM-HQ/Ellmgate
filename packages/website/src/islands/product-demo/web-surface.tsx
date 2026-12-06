import "./web.css"
import "./web-composer.css"
import { For, Show, type JSX } from "solid-js"
import {
  demoIdentity,
  sessionTitles,
  surfaceAgent,
  webQuotaMessage,
  type DemoAttachment,
  type DemoTurn,
} from "@/data/product-demo-scenarios"
import {
  WEB_HERO,
  WEB_HERO_SUB,
  WEB_PLACEHOLDER,
  WEB_SEARCH_LABEL,
  WEB_SEARCH_POLICY,
  WEB_THINKING,
} from "@/data/app-demo-branding"
import {
  activeLimit,
  assistantTurn,
  awaitingReply,
  Caret,
  createFollow,
  Icon,
  MARK_SRC,
  userTurn,
  WindowDots,
  type IconName,
  type StageProps,
} from "./shared"

type ComposerProps = Pick<StageProps, "typing" | "typingAttachment" | "isTyping"> & {
  readonly notice?: string
  readonly toolsOpen: boolean
}

function WebSidebar(props: { active: string | null }) {
  return (
    <aside class="pd-web-sidebar" aria-label="Sidebar">
      <div class="pd-web-sidebar-head">
        <img class="pd-web-logo-img" src={MARK_SRC} alt="" width={36} height={36} />
        <span class="pd-web-sidebar-toggle" aria-hidden="true">
          <Icon name="panel-left" size={20} weight={1.5} />
        </span>
      </div>
      <div class="pd-web-nav">
        <span class="pd-web-nav-tab active">
          <Icon name="message-circle-more" size={20} weight={1.5} />
          <span>New chat</span>
        </span>
        <span class="pd-web-nav-tab">
          <Icon name="folder" size={20} weight={1.5} />
          <span>Projects</span>
        </span>
      </div>
      <div class="pd-web-sessions">
        <span class="pd-web-sessions-toggle">
          <span>Sessions</span>
          <Icon name="chevron-down" class="pd-web-sessions-chevron" size={16} weight={1.5} />
        </span>
        <span class="pd-web-search">Search chats…</span>
        <div class="pd-web-sessions-list">
          <For each={sessionTitles.web}>
            {(title) => <div class={`pd-web-srow ${props.active === title ? "active" : ""}`}>{title}</div>}
          </For>
        </div>
      </div>
      <div class="pd-web-sidebar-foot">
        <span class="pd-web-user-btn">
          <span class="pd-web-user-avatar">{demoIdentity.initials}</span>
          <span class="pd-web-user-name">{demoIdentity.displayName}</span>
        </span>
      </div>
    </aside>
  )
}

function WebPill(props: { icon: IconName; label: string; open?: boolean }) {
  return (
    <span class={`pd-web-pill ${props.open ? "open" : ""}`}>
      <Icon name={props.icon} class="pd-web-pill-icon" size={18} weight={1.5} />
      <span class="pd-web-pill-label">{props.label}</span>
      <Icon name="chevron-down" class="pd-web-pill-chevron" size={16} weight={1.5} />
    </span>
  )
}

function WebToolsMenu() {
  return (
    <div class="pd-web-tools pd-enter" role="status">
      <div class="pd-web-tools-row" aria-disabled="true">
        <Icon name="globe" size={16} />
        <span>{WEB_SEARCH_LABEL}</span>
      </div>
      <p class="pd-web-tools-hint">{WEB_SEARCH_POLICY}</p>
    </div>
  )
}

function WebStagedAttachment(props: { attachment: DemoAttachment }) {
  return (
    <div class="pd-web-staged" title={props.attachment.name}>
      <div class="pd-web-staged-box">
        <span class="pd-web-staged-kind">{props.attachment.kind}</span>
      </div>
      <span class="pd-web-staged-remove" aria-hidden="true">
        <Icon name="x" size={12} />
      </span>
    </div>
  )
}

function WebComposer(props: ComposerProps) {
  const sendActive = () => Boolean(props.typing.trim() || props.typingAttachment)
  return (
    <div class="pd-web-composer-wrap">
      <Show when={props.notice}>
        <p class="pd-web-flow-error pd-enter" role="alert">
          {props.notice}
        </p>
      </Show>
      <div class="pd-web-composer">
        <div class="pd-web-composer-textarea">
          <Show
            when={props.typing || props.typingAttachment}
            fallback={<span class="pd-web-placeholder">{WEB_PLACEHOLDER}</span>}
          >
            <span>{props.typing}</span>
            <Caret show={props.isTyping} class="pd-caret-web" />
          </Show>
        </div>
        <Show when={props.typingAttachment}>
          {(attachment) => (
            <div class="pd-web-composer-staged">
              <WebStagedAttachment attachment={attachment()} />
            </div>
          )}
        </Show>
        <div class="pd-web-composer-footer">
          <div class="pd-web-composer-leading">
            <span class="pd-web-iconbtn" aria-hidden="true">
              <Icon name="circle-plus" size={20} weight={1.5} />
            </span>
            <WebPill icon="bot" label={surfaceAgent.web} />
            <span class="pd-web-tools-anchor">
              <WebPill icon="sliders" label="Tools" open={props.toolsOpen} />
              <Show when={props.toolsOpen}>
                <WebToolsMenu />
              </Show>
            </span>
          </div>
          <div class="pd-web-composer-toolbar">
            <WebPill icon="cpu" label={demoIdentity.model.name} />
          </div>
          <span class="pd-web-iconbtn" aria-hidden="true">
            <Icon name="mic" size={20} weight={1.5} />
          </span>
          <span class={`pd-web-send-btn ${sendActive() ? "active" : "idle"}`} aria-hidden="true">
            <Icon name="send" size={16} />
          </span>
        </div>
      </div>
    </div>
  )
}

function WebChrome(props: { children: JSX.Element }) {
  return (
    <div class="pd-window pd-web">
      <div class="pd-browserbar">
        <WindowDots />
        <span class="pd-urlbar">
          <Icon name="lock" size={11} weight={2} class="pd-lock" />
          {demoIdentity.webHost}
        </span>
      </div>
      <div class="pd-web-shell">{props.children}</div>
    </div>
  )
}

function WebMessage(props: { turn: DemoTurn }) {
  return (
    <>
      <Show when={userTurn(props.turn)}>
        {(turn) => (
          <div class="pd-web-row pd-web-row-user pd-enter">
            <div class="pd-web-user-col">
              <div class="pd-web-bubble">{turn().text}</div>
              <Show when={turn().attachment}>
                {(attachment) => (
                  <div class="pd-web-msg-attachments">
                    <span class="pd-web-file-chip">
                      <span class="pd-web-file-chip-name">{attachment().name}</span>
                      <span class="pd-web-file-chip-size">{attachment().size}</span>
                    </span>
                  </div>
                )}
              </Show>
            </div>
          </div>
        )}
      </Show>
      <Show when={assistantTurn(props.turn)}>
        {(turn) => (
          <div class="pd-web-row pd-web-row-assistant pd-enter">
            <div class="pd-web-assistant">{turn().text}</div>
          </div>
        )}
      </Show>
    </>
  )
}

export function WebSurface(props: StageProps) {
  const session = () => props.phase === "session"
  const follow = createFollow(() => [props.events, props.busy])
  const notice = () => {
    const limit = activeLimit(props.events)
    return limit ? webQuotaMessage(limit.limit) : undefined
  }
  const toolsOpen = () => props.events.at(-1)?.kind === "policy" && !props.isTyping && props.typing === ""
  const composer = () => (
    <WebComposer
      typing={props.typing}
      typingAttachment={props.typingAttachment}
      isTyping={props.isTyping}
      notice={notice()}
      toolsOpen={toolsOpen()}
    />
  )
  return (
    <WebChrome>
      <WebSidebar active={session() ? (sessionTitles.web[0] ?? null) : null} />
      <Show
        when={session()}
        fallback={
          <div class="pd-web-main pd-web-main-home">
            <div class="pd-web-home-inner">
              <div class="pd-web-hero-row">
                <img class="pd-web-hero-mark" src={MARK_SRC} alt="" width={60} height={60} />
                <p class="pd-web-hero-title">{WEB_HERO}</p>
              </div>
              <p class="pd-web-hero-sub">{WEB_HERO_SUB}</p>
              {composer()}
            </div>
          </div>
        }
      >
        <div class="pd-web-main pd-web-main-session">
          <div class="pd-web-msgs" ref={follow}>
            <For each={props.events}>{(turn) => <WebMessage turn={turn} />}</For>
            <Show when={awaitingReply(props)}>
              <div class="pd-web-thinking" role="status">
                <img src={MARK_SRC} alt="" width={20} height={20} />
                <span>{WEB_THINKING}</span>
              </div>
            </Show>
          </div>
          {composer()}
        </div>
      </Show>
    </WebChrome>
  )
}
