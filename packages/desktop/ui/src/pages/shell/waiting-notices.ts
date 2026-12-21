import type { EventFrame } from "@ellmgate-ai/sdk"

export type WaitingKind = "permission" | "question" | "lesson" | "hold"

export type WaitingItem = { readonly key: string; readonly sessionId: string; readonly kind: WaitingKind }

export const NOTIFIED_LIMIT = 500

export function waitingItemOf(frame: EventFrame): WaitingItem | undefined {
  switch (frame.event) {
    case "approval.requested": {
      const { id, sessionId, rootSessionId } = frame.data.approval
      return { key: `approval:${id}`, sessionId: rootSessionId ?? sessionId, kind: "permission" }
    }
    case "question.requested": {
      const { id, sessionId, rootSessionId } = frame.data.question
      return { key: `question:${id}`, sessionId: rootSessionId ?? sessionId, kind: "question" }
    }
    case "improvement.progress": {
      const lesson = frame.data.pendingLesson
      return lesson ? { key: `lesson:${lesson.id}`, sessionId: frame.data.sessionId, kind: "lesson" } : undefined
    }
    case "session.policy_blocked": {
      const { sessionId, hold } = frame.data
      return hold.acknowledgementRequired
        ? { key: `hold:${sessionId}:${hold.heldAt}`, sessionId, kind: "hold" }
        : undefined
    }
    default:
      return undefined
  }
}

export function createNotifiedOnce(limit = NOTIFIED_LIMIT) {
  const seen = new Set<string>()
  return {
    first(key: string): boolean {
      if (seen.has(key)) return false
      seen.add(key)
      if (seen.size > limit) seen.delete(seen.values().next().value ?? key)
      return true
    },
  }
}

const COPY = {
  permission: { title: "attention.approval.title", description: "attention.approval.body" },
  question: { title: "attention.ask.title", description: "attention.ask.body" },
  lesson: { title: "attention.lesson.title", description: "attention.lesson.body" },
  hold: { title: "attention.hold.title", description: "attention.hold.body" },
} as const

export const waitingCopy = (kind: WaitingKind) => COPY[kind]
