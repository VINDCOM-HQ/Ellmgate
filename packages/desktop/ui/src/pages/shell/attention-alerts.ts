import { createEffect, onCleanup, onMount, type Accessor } from "solid-js"
import { toBase64Url } from "@ellmgate-ai/util/base64url"
import { fileNameOf } from "@ellmgate-ai/util/file-path"
import { showToast, toaster } from "@ellmgate-ai/ui/feedback/toast"
import { createScopedCache } from "@/utils/scoped-cache"
import { agentsMdToast } from "@/utils/agents-md-notice"
import { playChime } from "@/utils/chime"
import { WorkspaceReadiness } from "@/utils/workspace-readiness"
import { noticeOnce } from "@ellmgate-ai/sdk/budget-notice"
import type { EventFrame } from "@ellmgate-ai/sdk"
import type { useEngineClient } from "@/context/engine/engine-client"
import type { useWorkspaceStore } from "@/context/workspace/workspace-store"
import type { useLocale } from "@/context/locale/locale"
import type { useHost } from "@/context/host/host-bridge"
import type { usePreferences } from "@/context/preferences/preferences"
import {
  ALERT_CACHE_LIMIT,
  ALERT_CACHE_TTL_MS,
  alertKey,
  attentionCopy,
  attentionKindOf,
  BUDGET_NOTICE_TITLE,
  budgetNoticeDescription,
  attachmentsOmittedDescription,
  ATTACHMENTS_OMITTED_TITLE,
  isSecurityNotice,
  isWatchingSession,
  securityNoticeDescription,
  securityNoticeTitle,
  withinCooldown,
  type AttentionKind,
} from "./attention"
import { createNotifiedOnce, waitingCopy, waitingItemOf } from "./waiting-notices"

type AlertDeps = {
  engineClient: ReturnType<typeof useEngineClient>
  workspaceStore: ReturnType<typeof useWorkspaceStore>
  i18n: ReturnType<typeof useLocale>
  hostBridge: ReturnType<typeof useHost>
  preferences: ReturnType<typeof usePreferences>
  currentDir: Accessor<string>
  currentSession: Accessor<string | undefined>
  navigate: (href: string) => void
  windowFocused?: () => boolean
}

type SdkEvent = Parameters<Parameters<ReturnType<typeof useEngineClient>["event"]["listen"]>[0]>[0]

type WorktreeFailureReason = Extract<EventFrame, { event: "worktree.creation.failed" }>["data"]["reason"]

const WORKTREE_FAILURE_TEXT = {
  populate_failed: "worktrees.createFailed",
} as const satisfies Record<WorktreeFailureReason, string>

function askedSession(frame: EventFrame): string | undefined {
  if (frame.event === "approval.requested") return frame.data.approval.sessionId
  if (frame.event === "question.requested") return frame.data.question.sessionId
  return undefined
}

function createAlertMemory() {
  const toasts = createScopedCache<number>(() => 0, {
    maxEntries: ALERT_CACHE_LIMIT,
    ttlMs: ALERT_CACHE_TTL_MS,
    dispose: (id) => {
      if (id) toaster.dismiss(id)
    },
  })
  const alertedAt = createScopedCache<number>(() => 0, { maxEntries: ALERT_CACHE_LIMIT, ttlMs: ALERT_CACHE_TTL_MS })
  const forget = (key: string) => {
    if (toasts.peek(key) === undefined) return
    toasts.delete(key)
    alertedAt.delete(key)
  }
  const replaceToast = (key: string, id: number) => {
    const previous = toasts.peek(key)
    if (previous !== undefined) toaster.dismiss(previous)
    toasts.set(key, id)
  }
  return { alertedAt, forget, replaceToast, notified: createNotifiedOnce() }
}

export function useAttentionAlerts(deps: AlertDeps) {
  const { i18n, preferences, hostBridge } = deps

  const announceAttention = (
    event: SdkEvent,
    sessionId: string,
    kind: AttentionKind,
    memory: ReturnType<typeof createAlertMemory>,
  ) => {
    const directory = event.name
    const props = { sessionId }
    const [child] = deps.workspaceStore.child(directory, { bootstrap: false })
    const session = child.session.find((candidate) => candidate.id === props.sessionId)
    const key = alertKey(directory, props.sessionId)
    const copy = attentionCopy(kind)
    const title = i18n.t(copy.title)
    const description = i18n.t(copy.description, {
      sessionTitle: session?.title ?? i18n.t("chats.untitled"),
      projectName: fileNameOf(directory),
    })
    const href = `/${toBase64Url(directory)}/session/${props.sessionId}`

    const now = Date.now()
    if (withinCooldown(memory.alertedAt.peek(key) ?? 0, now)) return
    memory.alertedAt.set(key, now)

    if (kind === "permission") playChime(preferences.sounds.permissions())

    const target = { directory, sessionId: props.sessionId, parentId: session?.parentId }
    if (isWatchingSession(target, { currentDir: deps.currentDir(), currentSession: deps.currentSession() })) return

    const id = showToast({
      sticky: true,
      glyph: copy.icon,
      title,
      description,
      actions: [
        { label: i18n.t("attention.open"), onClick: () => deps.navigate(href) },
        { label: i18n.t("shared.btn.dismiss"), onClick: "dismiss" },
      ],
    })
    memory.replaceToast(key, id)
  }

  const windowFocused = deps.windowFocused ?? (() => document.hasFocus())

  const notifyWaiting = (event: SdkEvent, notified: ReturnType<typeof createNotifiedOnce>) => {
    const item = waitingItemOf(event.details)
    if (!item) return
    const permissionLike = item.kind === "permission" || item.kind === "hold"
    const enabled = permissionLike ? preferences.notifications.permissions() : preferences.notifications.agent()
    if (!enabled || windowFocused() || !notified.first(item.key)) return
    const directory = event.name
    const [child] = deps.workspaceStore.child(directory, { bootstrap: false })
    const session = child.session.find((candidate) => candidate.id === item.sessionId)
    const copy = waitingCopy(item.kind)
    const description = i18n.t(copy.description, {
      sessionTitle: session?.title ?? i18n.t("chats.untitled"),
      projectName: fileNameOf(directory),
    })
    void hostBridge.notify(i18n.t(copy.title), description, `/${toBase64Url(directory)}/session/${item.sessionId}`)
  }

  let seenBudgetNotices: ReadonlySet<string> = new Set()

  const announceBudget = (data: Extract<EventFrame, { event: "session.budget.warned" }>["data"]) => {
    const once = noticeOnce(seenBudgetNotices, data)
    if (!once.show) return
    seenBudgetNotices = once.seen
    const description = budgetNoticeDescription(data)
    showToast({
      tone: "warning",
      title: i18n.t(BUDGET_NOTICE_TITLE),
      description: i18n.t(description.key, { budget: i18n.t(description.budget) }),
    })
  }

  const handle = (event: SdkEvent, memory: ReturnType<typeof createAlertMemory>) => {
    notifyWaiting(event, memory.notified)
    const agentsNotice = agentsMdToast(event.details, {
      openBackupFolderLabel: i18n.t("attention.agentsMd.backups"),
      dismissLabel: i18n.t("shared.btn.dismiss"),
    })
    if (agentsNotice) {
      showToast(agentsNotice)
      return
    }
    const frame = event.details
    if (frame.event === "worktree.created") {
      WorkspaceReadiness.markReady(event.name)
      return
    }
    if (frame.event === "session.secret.detected" || frame.event === "session.dlp.redacted") {
      const description = isSecurityNotice(frame.event) ? securityNoticeDescription(frame) : undefined
      if (description)
        showToast({
          title: i18n.t(securityNoticeTitle(frame.event)),
          description: i18n.t(description.key, description.params),
        })
      return
    }
    if (frame.event === "session.budget.warned") {
      announceBudget(frame.data)
      return
    }
    if (frame.event === "session.attachments.omitted") {
      const description = attachmentsOmittedDescription(frame.data)
      if (description)
        showToast({
          tone: "warning",
          title: i18n.t(ATTACHMENTS_OMITTED_TITLE),
          description: i18n.t(description.key, description.params),
        })
      return
    }
    if (frame.event === "worktree.creation.failed") {
      WorkspaceReadiness.markFailed(event.name, i18n.t(WORKTREE_FAILURE_TEXT[frame.data.reason]))
      return
    }
    const sessionId = askedSession(frame)
    const kind = attentionKindOf(frame.event)
    if (!kind || !sessionId) return
    announceAttention(event, sessionId, kind, memory)
  }

  onMount(() => {
    const memory = createAlertMemory()
    onCleanup(deps.engineClient.event.listen((event) => handle(event, memory)))

    createEffect(() => {
      const directory = deps.currentDir()
      const sessionId = deps.currentSession()
      if (!directory || !sessionId) return
      memory.forget(alertKey(directory, sessionId))
      const [child] = deps.workspaceStore.child(directory, { bootstrap: false })
      child.session
        .filter((candidate) => candidate.parentId === sessionId)
        .forEach((candidate) => memory.forget(alertKey(directory, candidate.id)))
    })
  })
}
