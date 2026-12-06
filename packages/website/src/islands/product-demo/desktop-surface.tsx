import "./desktop.css"
import { For, Show, type JSX } from "solid-js"
import {
  demoIdentity,
  ENGINE_QUOTA_MESSAGE,
  sessionTitles,
  surfaceAgent,
  type DemoTurn,
} from "@/data/product-demo-scenarios"
import {
  DESKTOP_BLOCKED,
  DESKTOP_FILTER,
  DESKTOP_HERO,
  DESKTOP_PLACEHOLDER,
  DESKTOP_SEARCH,
} from "@/data/app-demo-branding"
import {
  activeLimit,
  assistantTurn,
  capitalise,
  Caret,
  createFollow,
  Icon,
  MARK_SRC,
  toolLabel,
  toolTurn,
  userTurn,
  WindowDots,
  type Phase,
  type StageProps,
} from "./shared"

type ToolTurn = Extract<DemoTurn, { kind: "tool" }>

function DesktopSidebar(props: { active: string | null }) {
  return (
    <aside class="pd-desktop-sidebar" aria-label="Sidebar">
      <div class="pd-desktop-sidebar-head">
        <img class="pd-desktop-logo-img" src={MARK_SRC} alt="" width={24} height={24} />
        <span class="pd-desktop-glyph" aria-hidden="true">
          <Icon name="panel-left" size={16} />
        </span>
      </div>
      <div class="pd-desktop-tabs">
        <span class="pd-desktop-tab active">Chats</span>
        <span class="pd-desktop-tab">Projects</span>
      </div>
      <span class="pd-desktop-newchat">
        <Icon name="plus" size={14} />
        <span>New chat</span>
      </span>
      <span class="pd-desktop-search">{DESKTOP_FILTER}</span>
      <div class="pd-desktop-sessions">
        <For each={sessionTitles.desktop}>
          {(title) => <div class={`pd-desktop-srow ${props.active === title ? "active" : ""}`}>{title}</div>}
        </For>
      </div>
      <div class="pd-desktop-sidebar-foot">
        <span class="pd-desktop-glyph" aria-hidden="true">
          <Icon name="gear" size={16} />
        </span>
        <span class="pd-desktop-glyph" aria-hidden="true">
          <Icon name="help" size={16} />
        </span>
        <span class="pd-desktop-account">
          <span class="pd-desktop-avatar">{demoIdentity.initials}</span>
          <span class="pd-desktop-account-name">{demoIdentity.displayName}</span>
        </span>
      </div>
    </aside>
  )
}

function DesktopComposer(props: Pick<StageProps, "typing" | "isTyping">) {
  const sendActive = () => Boolean(props.typing.trim())
  return (
    <div class="pd-desktop-composer-wrap">
      <div class="pd-desktop-composer">
        <div class="pd-desktop-editor">
          <Show when={props.typing} fallback={<span class="pd-desktop-hint">{DESKTOP_PLACEHOLDER}</span>}>
            <span>{props.typing}</span>
            <Caret show={props.isTyping} class="pd-caret-desktop" />
          </Show>
        </div>
        <div class="pd-desktop-toolbar">
          <div class="pd-desktop-toolbar-left">
            <span class="pd-desktop-ghost">
              <Icon name="folder" size={14} class="pd-desktop-ghost-icon" />
              {demoIdentity.workspace}
            </span>
            <span class="pd-desktop-ghost">
              {capitalise(surfaceAgent.desktop)}
              <Icon name="chevron-down" size={14} class="pd-desktop-ghost-icon" />
            </span>
            <span class="pd-desktop-ghost">
              <span class="pd-desktop-provider" aria-hidden="true" />
              {demoIdentity.model.name}
              <Icon name="chevron-down" size={14} class="pd-desktop-ghost-icon" />
            </span>
          </div>
          <div class="pd-desktop-toolbar-right">
            <span class="pd-desktop-iconbtn" aria-hidden="true">
              <Icon name="image" size={18} weight={1.5} />
            </span>
            <span class="pd-desktop-iconbtn" aria-hidden="true">
              <Icon name="mic" size={18} weight={1.5} />
            </span>
            <span class={`pd-desktop-send ${sendActive() ? "active" : "idle"}`} aria-hidden="true">
              <Icon name="arrow-up" size={14} weight={2} />
            </span>
          </div>
        </div>
      </div>
    </div>
  )
}

function DesktopChrome(props: { phase: Phase; children: JSX.Element }) {
  return (
    <div class="pd-window pd-desktop">
      <div class="pd-titlebar">
        <WindowDots />
        <span class="pd-desktop-bar-nav" aria-hidden="true">
          <Icon name="panel-left" size={16} />
          <Icon name="arrow-left" size={16} />
          <Icon name="arrow-right" size={16} />
        </span>
        <span class="pd-desktop-bar-center">
          <Show when={props.phase === "session"}>
            <span class="pd-desktop-file-search">
              <Icon name="search" size={14} />
              {DESKTOP_SEARCH}
            </span>
          </Show>
        </span>
      </div>
      <div class="pd-desktop-shell">{props.children}</div>
    </div>
  )
}

function DesktopToolRow(props: { turn: ToolTurn }) {
  return (
    <Show
      when={props.turn.outcome === "blocked"}
      fallback={
        <div class="pd-desktop-tool pd-enter">
          <Icon name="terminal" size={14} />
          <span class="pd-desktop-tool-label">{toolLabel(props.turn.tool)}</span>
          <span class="pd-desktop-tool-detail">{props.turn.target}</span>
        </div>
      }
    >
      <div class="pd-desktop-tool-error pd-enter" role="status">
        <Icon name="ban" size={14} weight={2} />
        <span class="pd-desktop-tool-error-title">{DESKTOP_BLOCKED}</span>
      </div>
    </Show>
  )
}

function DesktopMessage(props: { turn: DemoTurn }) {
  return (
    <>
      <Show when={userTurn(props.turn)}>{(turn) => <div class="pd-desktop-user pd-enter">{turn().text}</div>}</Show>
      <Show when={toolTurn(props.turn)}>{(turn) => <DesktopToolRow turn={turn()} />}</Show>
      <Show when={assistantTurn(props.turn)}>
        {(turn) => <div class="pd-desktop-assistant pd-enter">{turn().text}</div>}
      </Show>
    </>
  )
}

function DesktopToast() {
  return (
    <div class="pd-desktop-toast pd-enter" role="alert">
      <Icon name="ban" size={16} weight={2} class="pd-desktop-toast-icon" />
      <span>{ENGINE_QUOTA_MESSAGE}</span>
      <Icon name="x" size={14} class="pd-desktop-toast-close" />
    </div>
  )
}

export function DesktopSurface(props: StageProps) {
  const session = () => props.phase === "session"
  const follow = createFollow(() => props.events)
  return (
    <DesktopChrome phase={props.phase}>
      <DesktopSidebar active={session() ? (sessionTitles.desktop[0] ?? null) : null} />
      <div class="pd-desktop-main">
        <Show when={activeLimit(props.events)}>
          <DesktopToast />
        </Show>
        <Show
          when={session()}
          fallback={
            <div class="pd-desktop-hero">
              <img class="pd-desktop-hero-logo" src={MARK_SRC} alt="" width={64} height={64} />
              <p class="pd-desktop-hero-title">{DESKTOP_HERO}</p>
              <span class="pd-desktop-folder-pill">
                <span class="pd-desktop-folder-label">Folder</span>
                <span class="pd-desktop-folder-name">{demoIdentity.workspace}</span>
              </span>
            </div>
          }
        >
          <div class="pd-desktop-msgs" ref={follow}>
            <For each={props.events}>{(turn) => <DesktopMessage turn={turn} />}</For>
          </div>
        </Show>
        <DesktopComposer typing={props.typing} isTyping={props.isTyping} />
      </div>
    </DesktopChrome>
  )
}
