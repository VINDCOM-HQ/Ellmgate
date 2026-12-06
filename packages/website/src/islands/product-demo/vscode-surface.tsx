import "./vscode.css"
import { For, Show } from "solid-js"
import { demoIdentity } from "@/data/product-demo-scenarios"
import {
  VSCODE_BRANCH,
  VSCODE_CHAT_VIEW,
  VSCODE_CONTAINER_TITLE,
  VSCODE_EDITOR_LINES,
  VSCODE_EDITOR_TABS,
  VSCODE_MCP_VIEW,
  VSCODE_STATUS_ITEMS,
  VSCODE_STATUS_RIGHT,
} from "@/data/vscode-demo-branding"
import { Icon, WindowDots, type IconName, type StageProps } from "./shared"
import { VscodeChatView } from "./vscode-chat"

const ACTIVITY_ITEMS: readonly IconName[] = ["files", "search", "git-branch", "play", "blocks"]

function VsTitlebar() {
  return (
    <div class="pd-vs-titlebar">
      <WindowDots />
      <span class="pd-vs-command">
        <Icon name="search" size={13} />
        {demoIdentity.workspace}
      </span>
      <span class="pd-vs-layout" aria-hidden="true">
        <Icon name="panel-left" size={15} />
      </span>
    </div>
  )
}

function VsActivityBar() {
  return (
    <div class="pd-vs-activity" aria-hidden="true">
      <For each={ACTIVITY_ITEMS}>
        {(icon) => (
          <span class="pd-vs-activity-item">
            <Icon name={icon} size={22} weight={1.5} />
          </span>
        )}
      </For>
      <span class="pd-vs-activity-item active">
        <span class="pd-vs-activity-mark" />
      </span>
      <span class="pd-vs-activity-spacer" />
      <span class="pd-vs-activity-item">
        <Icon name="circle-user" size={22} weight={1.5} />
      </span>
      <span class="pd-vs-activity-item">
        <Icon name="gear" size={22} weight={1.5} />
      </span>
    </div>
  )
}

function VsSidebar(props: StageProps) {
  return (
    <aside class="pd-vs-sidebar" aria-label={`${VSCODE_CONTAINER_TITLE} ${VSCODE_CHAT_VIEW}`}>
      <div class="pd-vs-sidebar-title">
        <span>{VSCODE_CONTAINER_TITLE}</span>
        <Icon name="ellipsis" size={16} />
      </div>
      <div class="pd-vs-pane-head">
        <Icon name="chevron-down" size={14} />
        <span>{VSCODE_CHAT_VIEW}</span>
      </div>
      <div class="pd-vs-webview">
        <VscodeChatView {...props} />
      </div>
      <div class="pd-vs-pane-head pd-vs-pane-collapsed">
        <Icon name="chevron-right" size={14} />
        <span>{VSCODE_MCP_VIEW}</span>
      </div>
    </aside>
  )
}

function VsEditor() {
  return (
    <section class="pd-vs-editor" aria-label="Editor">
      <div class="pd-vs-tabs">
        <For each={VSCODE_EDITOR_TABS}>
          {(tab, index) => (
            <span class={`pd-vs-tab ${index() === 0 ? "active" : ""}`}>
              {tab}
              <Show when={index() === 0}>
                <Icon name="x" size={13} class="pd-vs-tab-close" />
              </Show>
            </span>
          )}
        </For>
      </div>
      <div class="pd-vs-breadcrumbs">
        <span>{demoIdentity.workspace}</span>
        <Icon name="chevron-right" size={12} />
        <span>{VSCODE_EDITOR_TABS[0]}</span>
      </div>
      <pre class="pd-vs-code">
        <For each={VSCODE_EDITOR_LINES}>
          {(line, index) => (
            <span class={`pd-vs-line ${index() === 3 ? "current" : ""}`}>
              <span class="pd-vs-gutter">{index() + 1}</span>
              <span class="pd-vs-text">
                <For each={line}>{(token) => <span class={`pd-vs-code-${token.role}`}>{token.text}</span>}</For>
              </span>
            </span>
          )}
        </For>
      </pre>
    </section>
  )
}

function VsStatusBar() {
  return (
    <div class="pd-vs-statusbar">
      <span class="pd-vs-status-item">
        <Icon name="git-branch" size={13} />
        {VSCODE_BRANCH}
      </span>
      <span class="pd-vs-status-item">
        <Icon name="circle-x" size={13} />0
        <Icon name="triangle-alert" size={13} />0
      </span>
      <For each={VSCODE_STATUS_ITEMS}>
        {(item) => (
          <span class="pd-vs-status-item pd-vs-status-ext">
            <Icon name={item.icon} size={13} />
            {item.label}
          </span>
        )}
      </For>
      <span class="pd-vs-status-spacer" />
      <For each={VSCODE_STATUS_RIGHT}>{(item) => <span class="pd-vs-status-item pd-vs-status-meta">{item}</span>}</For>
    </div>
  )
}

export function VscodeSurface(props: StageProps) {
  return (
    <div class="pd-window pd-vscode">
      <VsTitlebar />
      <div class="pd-vs-body">
        <VsActivityBar />
        <VsSidebar {...props} />
        <VsEditor />
      </div>
      <VsStatusBar />
    </div>
  )
}
