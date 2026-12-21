import type { EngineFrame } from "./protocol"
import { askedInSession } from "./sub-agent-request"
import { labelledSentence } from "./harness-labels"

export const LESSON_WAITS_TEXT = "Ellmgate's improvement loop suggests a lesson. Keep or discard it in the chat."
export const HOLD_WAITS_TEXT = "Ellmgate paused this chat until you acknowledge your organisation's policy."

const REMEMBERED = 256

export type WaitingPorts = {
  readonly focused: () => boolean
  readonly notify: (text: string) => void
}

type Wait = { readonly key: string; readonly text: string }

function questionWait(frame: Extract<EngineFrame, { event: "question.requested" }>, open: string): Wait | undefined {
  const question = frame.data.question
  if (!askedInSession(question, open)) return undefined
  const asker = question.sessionId === open ? { ...question, agent: undefined } : question
  return { key: `question:${question.id}`, text: labelledSentence(asker, "is waiting for your answer") }
}

function waitOf(frame: EngineFrame, open: string): Wait | undefined {
  switch (frame.event) {
    case "question.requested":
      return questionWait(frame, open)
    case "improvement.progress": {
      const lesson = frame.data.pendingLesson
      if (frame.data.sessionId !== open || !lesson || lesson.status !== "pending") return undefined
      return { key: `lesson:${lesson.id}`, text: LESSON_WAITS_TEXT }
    }
    case "session.policy_blocked":
      if (frame.data.sessionId !== open || !frame.data.hold.acknowledgementRequired) return undefined
      return { key: `hold:${frame.data.sessionId}:${frame.data.hold.heldAt}`, text: HOLD_WAITS_TEXT }
    default:
      return undefined
  }
}

export class WaitingNotifier {
  private seen: readonly string[] = []

  constructor(private readonly ports: WaitingPorts) {}

  onFrame(frame: EngineFrame, openSessionId: string | undefined): void {
    if (!openSessionId) return
    const wait = waitOf(frame, openSessionId)
    if (!wait || this.seen.includes(wait.key)) return
    this.seen = [...this.seen, wait.key].slice(-REMEMBERED)
    if (!this.ports.focused()) this.ports.notify(wait.text)
  }
}
