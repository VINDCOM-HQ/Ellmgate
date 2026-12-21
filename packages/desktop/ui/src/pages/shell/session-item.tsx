import { createMemo, onCleanup, Show, type Accessor, type JSX } from "solid-js"
import { A, useNavigate, useParams } from "@solidjs/router"
import type { SessionMessage, AgentSession, PromptMessage } from "@ellmgate-ai/sdk"
import { toBase64Url } from "@ellmgate-ai/util/base64url"
import { ChangeCount } from "@ellmgate-ai/ui/files/change-count"
import { PeekCard } from "@ellmgate-ai/ui/overlays/peek-card"
import { Tooltip } from "@ellmgate-ai/ui/overlays/tooltip"
import { useWorkspaceStore } from "@/context/workspace/workspace-store"
import { useWorkbench } from "@/context/workbench/workbench"
import { useAlerts } from "@/context/alerts/alerts"
import { agentAccent } from "@/utils/agent-accent"
import { SessionRowActions, SessionPreview, StatusGlyph } from "./session-item-parts"
import { PinnedMark } from "./sidebar-row-menu"
import { awaitsPermission, isBusyStatus, lastUserAgent, promptText, sessionIndicator } from "./session-status"

export const HOVER_PREFETCH_DELAY_MS = 200

export type SessionItemProps = {
  session: AgentSession
  slug: string
  mobile?: boolean
  dense?: boolean
  popover?: boolean
  children: Map<string, string[]>
  sidebarExpanded: Accessor<boolean>
  sidebarHovering: Accessor<boolean>
  nav: Accessor<HTMLElement | undefined>
  hoverSession: Accessor<string | undefined>
  setHoverSession: (id: string | undefined) => void
  clearHoverProjectSoon: () => void
  prefetchSession: (session: AgentSession, priority?: "high" | "low") => void
  archiveSession: (session: AgentSession) => Promise<void>
  deleteSession: (session: AgentSession) => void
  pinned: boolean
  pinsReady: boolean
  togglePin: () => void
  renameSession: () => void
}

const ROW_STYLE = [
  "session-row group/session relative w-full cursor-default rounded-lg pr-3 pl-2.5 transition-colors duration-150",
  "hover:bg-frame-hover has-[.active]:bg-frame-active",
  "has-[[data-expanded]]:bg-frame-hover [&:has(:focus-visible)]:bg-frame-hover",
].join(" ")

const LINK_STYLE = [
  "flex w-full min-w-0 items-center justify-between gap-3 pe-7 text-left focus:outline-none",
].join(" ")

const CHANGES_STYLE = "group-hover/session:hidden group-active/session:hidden group-focus-within/session:hidden"

const PEEK = { openDelay: 1000, closeDelayWhileHovering: 600, gutter: 16, shift: -2 } as const

type RowModel = ReturnType<typeof sessionRowModel>

const isPrompt = (message: SessionMessage): message is PromptMessage => message.role === "user"

function delayedWarmup(warm: () => void) {
  const timer: { pending?: ReturnType<typeof setTimeout> } = {}
  const disarm = () => {
    if (timer.pending === undefined) return
    clearTimeout(timer.pending)
    timer.pending = undefined
  }
  const arm = () => {
    timer.pending ??= setTimeout(() => {
      timer.pending = undefined
      warm()
    }, HOVER_PREFETCH_DELAY_MS)
  }
  onCleanup(disarm)
  return { arm, disarm }
}

function revealPromptInPlace(messageId: string) {
  const previous = window.location.href
  const next = new URL(previous)
  next.hash = `message-${messageId}`
  window.history.replaceState(null, "", next)
  window.dispatchEvent(new HashChangeEvent("hashchange", { oldURL: previous, newURL: next.href }))
}

function sessionRowModel(props: SessionItemProps) {
  const [workspace] = useWorkspaceStore().child(props.session.workspacePath)
  const alerts = useAlerts()
  const id = () => props.session.id
  const transcript = () => workspace.message[id()]

  const waitingOnApproval = createMemo(() => awaitsPermission(workspace.permission, id(), props.children.get(id())))
  const indicator = createMemo(() =>
    sessionIndicator({
      working: !waitingOnApproval() && isBusyStatus(workspace.session_status[id()]?.status),
      recoverable: workspace.recoverable.includes(id()),
      permission: waitingOnApproval(),
      error: alerts.session.unseenHasError(id()),
      unseen: alerts.session.unseenCount(id()) > 0,
    }),
  )
  const accent = createMemo(() => {
    const agentName = lastUserAgent(transcript())
    if (!agentName) return undefined
    return agentAccent(agentName, workspace.agent.find((agent) => agent.name === agentName)?.color)
  })
  const prompts = createMemo(() => (transcript() ?? []).filter(isPrompt))

  return {
    id,
    busy: () => isBusyStatus(workspace.session_status[id()]?.status),
    indicator,
    accent,
    prompts,
    promptLabel: (message: PromptMessage) => promptText(workspace.block[message.id]),
    transcriptLoaded: () => transcript() !== undefined,
    href: () => `${props.slug}/session/${id()}`,
  }
}

function RowLink(props: { row: SessionItemProps; model: RowModel; onActivate: () => void }): JSX.Element {
  const warmup = delayedWarmup(() => props.row.prefetchSession(props.row.session))
  const spacing = () => (props.row.dense ? "py-0.5" : "py-1")
  return (
    <A
      href={props.model.href()}
      class={`${LINK_STYLE} ${spacing()}`}
      onPointerEnter={warmup.arm}
      onPointerLeave={warmup.disarm}
      onMouseEnter={warmup.arm}
      onMouseLeave={warmup.disarm}
      onFocus={() => props.row.prefetchSession(props.row.session, "high")}
      onClick={props.onActivate}
    >
      <div class="flex w-full items-center gap-1">
        <div
          class="flex size-6 shrink-0 items-center justify-center"
          style={{ color: props.model.accent() ?? "var(--primary)" }}
        >
          <StatusGlyph state={props.model.indicator()} agentTinted={props.model.accent() !== undefined} />
        </div>
                <span class="type-body min-w-0 grow-1 truncate text-foreground">{props.row.session.title}</span>
        <Show when={props.row.pinned}><PinnedMark /></Show>
        <Show when={props.row.session.changeSummary}>
          {(summary) => (
            <div class={CHANGES_STYLE}>
              <ChangeCount changes={summary()} />
            </div>
          )}
        </Show>
      </div>
    </A>
  )
}

export function SessionItem(props: SessionItemProps): JSX.Element {
  const params = useParams()
  const navigate = useNavigate()
  const workbench = useWorkbench()
  const model = sessionRowModel(props)
  const previewOnHover = () => (props.popover ?? true) && !props.mobile && props.sidebarExpanded()

  const jumpTo = (message: PromptMessage) => {
    if (model.id() === params.id) return revealPromptInPlace(message.id)
    workbench.pendingMessage.set(`${toBase64Url(props.session.workspacePath)}/${model.id()}`, message.id)
    navigate(model.href())
  }

  const activate = () => {
    props.setHoverSession(undefined)
    if (!workbench.sidebar.opened()) props.clearHoverProjectSoon()
  }

  const link = <RowLink row={props} model={model} onActivate={activate} />

  return (
    <div data-session-id={model.id()} class={ROW_STYLE}>
      <Show
        when={previewOnHover()}
        fallback={
          <Tooltip content={props.session.title} placement={props.mobile ? "bottom" : "right"} gutter={10}>
            {link}
          </Tooltip>
        }
      >
        <PeekCard
          openDelay={PEEK.openDelay}
          closeDelay={props.sidebarHovering() ? PEEK.closeDelayWhileHovering : 0}
          placement="right-start"
          gutter={PEEK.gutter}
          shift={PEEK.shift}
          anchor={link}
          portalTo={props.mobile ? undefined : props.nav()}
          open={props.hoverSession() === model.id()}
          onOpenChange={(open) => props.setHoverSession(open ? model.id() : undefined)}
        >
          <SessionPreview
            loaded={model.transcriptLoaded()}
            prompts={model.prompts()}
            label={model.promptLabel}
            onPick={jumpTo}
          />
        </PeekCard>
      </Show>
      <SessionRowActions
        dense={props.dense}
        busy={model.busy()}
        pinned={props.pinned}
        pinsReady={props.pinsReady}
        onPin={props.togglePin}
        onRename={props.renameSession}
        onArchive={() => void props.archiveSession(props.session)}
        onDelete={() => props.deleteSession(props.session)}
      />
    </div>
  )
}
