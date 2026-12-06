import type { AgentSession, EventFrame, TurnError } from "@ellmgate-ai/sdk"
import { toBase64Url } from "@ellmgate-ai/util/base64url"
import {
  COMPACTED_NOTICE,
  accountSuspendedMessage,
  contextOverflowMessage,
  quotaExceededMessage,
} from "../session-notices"
import type { TranslationKey } from "../locale/locale"

type AlertBase = {
  directory?: string
  session?: string
  metadata?: unknown
  time: number
  viewed: boolean
}

export type AlertRecord =
  | (AlertBase & { type: "turn-complete" })
  | (AlertBase & { type: "error"; error: TurnError })
  | (AlertBase & { type: "permission-ask" })

export type AlertChannel = "agent" | "errors" | "permissions"

export type ToastSpec = {
  title?: string
  description: string
  tone: "neutral" | "success" | "error"
  glyph?: "circle-ban-sign"
}

export type Reaction = {
  record?: AlertRecord
  sound?: AlertChannel
  toasts: ToastSpec[]
  notify?: { channel: AlertChannel; title: string; body: string; href: string }
}

export type PlanContext = {
  directory: string
  now: number
  isViewed: (sessionId: string | undefined) => boolean
  findSession: (sessionId: string) => AgentSession | undefined
  t: (key: TranslationKey) => string
}

const MAX_ALERTS = 500
const ALERT_TTL_MS = 30 * 24 * 60 * 60 * 1000

export const WATCHED_EVENTS: ReadonlySet<EventFrame["event"]> = new Set<EventFrame["event"]>([
  "session.turn.finished",
  "session.turn.failed",
  "session.context.compacted",
  "approval.requested",
  "session.background_task.finished",
  "session.background_task.failed",
])

const NOTHING: Reaction = { toasts: [] }

export function pruneAlerts(list: readonly AlertRecord[], now = Date.now()) {
  const fresh = list.filter((entry) => entry.time >= now - ALERT_TTL_MS)
  return fresh.length > MAX_ALERTS ? fresh.slice(-MAX_ALERTS) : fresh
}

export function sessionHref(directory: string, sessionId?: string) {
  const root = `/${toBase64Url(directory)}`
  return sessionId ? `${root}/session/${sessionId}` : root
}

function onIdle(ctx: PlanContext, sessionId: string): Reaction {
  const session = ctx.findSession(sessionId)
  if (session?.parentId) return NOTHING
  return {
    record: {
      type: "turn-complete",
      directory: ctx.directory,
      session: sessionId,
      time: ctx.now,
      viewed: ctx.isViewed(sessionId),
    },
    sound: "agent",
    toasts: [],
    notify: {
      channel: "agent",
      title: ctx.t("attention.reply.ready"),
      body: session?.title ?? sessionId,
      href: sessionHref(ctx.directory, sessionId),
    },
  }
}

function onError(ctx: PlanContext, failure: { sessionId?: string; error: TurnError }): Reaction {
  const sessionId = failure.sessionId
  const session = sessionId ? ctx.findSession(sessionId) : undefined
  if (session?.parentId) return NOTHING
  const error = failure.error
  const special = [contextOverflowMessage(error), quotaExceededMessage(error), accountSuspendedMessage(error)].filter(
    (message): message is string => !!message,
  )
  const viewed = ctx.isViewed(sessionId)
  const fallback = error.message.trim() || ctx.t("attention.reply.failedBody")
  return {
    record: { type: "error", directory: ctx.directory, session: sessionId ?? "global", time: ctx.now, viewed, error },
    sound: "errors",
    toasts: viewed ? special.map((description) => ({ description, tone: "error", glyph: "circle-ban-sign" })) : [],
    notify: {
      channel: "errors",
      title: ctx.t("attention.reply.failed"),
      body: special[0] ?? session?.title ?? fallback,
      href: sessionHref(ctx.directory, sessionId),
    },
  }
}

function onApproval(ctx: PlanContext, approval: { sessionId: string; permission: string }): Reaction {
  const sessionId = approval.sessionId
  return {
    record: {
      type: "permission-ask",
      directory: ctx.directory,
      session: sessionId,
      time: ctx.now,
      viewed: ctx.isViewed(sessionId),
    },
    sound: "permissions",
    toasts: [],
    notify: {
      channel: "permissions",
      title: `Approval needed: ${approval.permission || "tool"}`,
      body: ctx.findSession(sessionId)?.title ?? sessionId,
      href: sessionHref(ctx.directory, sessionId),
    },
  }
}

function onBackground(ctx: PlanContext, properties: { sessionId: string; title: string }, failed: boolean): Reaction {
  const title = ctx.t(failed ? "attention.background.failed" : "attention.background.done")
  const channel: AlertChannel = failed ? "errors" : "agent"
  return {
    sound: channel,
    toasts: [{ title, description: properties.title, tone: failed ? "error" : "success" }],
    notify: { channel, title, body: properties.title, href: sessionHref(ctx.directory, properties.sessionId) },
  }
}

export function planAlert(ctx: PlanContext, frame: EventFrame): Reaction {
  switch (frame.event) {
    case "session.turn.finished":
      return onIdle(ctx, frame.data.sessionId)
    case "session.turn.failed":
      return onError(ctx, frame.data)
    case "session.context.compacted":
      return ctx.isViewed(frame.data.sessionId)
        ? { toasts: [{ description: COMPACTED_NOTICE, tone: "neutral" }] }
        : NOTHING
    case "approval.requested":
      return onApproval(ctx, frame.data.approval)
    case "session.background_task.finished":
      return onBackground(ctx, frame.data, false)
    case "session.background_task.failed":
      return onBackground(ctx, frame.data, true)
    default:
      return NOTHING
  }
}
