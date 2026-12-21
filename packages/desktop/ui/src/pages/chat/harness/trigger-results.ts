import type {
  HarnessTriggerAction,
  HarnessTriggerEvent,
  HarnessTriggerOutcome,
  HarnessTriggerRanEvent,
} from "@ellmgate-ai/sdk"
import type { ChipTone } from "@ellmgate-ai/ui/feedback/chip"
import { displayName } from "./request-origin"

export const MAX_RESULTS_PER_TURN = 24
export const MAX_SESSIONS = 32

export type TriggerResult = {
  readonly key: string
  readonly sessionId: string
  readonly name: string
  readonly event: HarnessTriggerEvent
  readonly action: HarnessTriggerAction
  readonly outcome: HarnessTriggerOutcome
  readonly exitCode: number | undefined
  readonly childSessionId: string | undefined
}

export type TriggerBook = Readonly<Record<string, Readonly<Record<string, readonly TriggerResult[]>>>>

type TriggerSource = Pick<HarnessTriggerRanEvent, "sessionId" | "rootSessionId">

export function countsForOpenSession(event: TriggerSource, openId: string, tree: ReadonlySet<string>): boolean {
  return event.sessionId === openId || event.rootSessionId === openId || tree.has(event.sessionId)
}

export function triggerResult(event: HarnessTriggerRanEvent): TriggerResult {
  return {
    key: event.resultId,
    sessionId: event.sessionId,
    name: displayName(event.name) ?? "",
    event: event.event,
    action: event.action,
    outcome: event.outcome,
    exitCode: event.outcome === "failed" ? event.exitCode : undefined,
    childSessionId: event.outcome === "delegated" ? event.childSessionId : undefined,
  }
}

function withoutOldest(book: TriggerBook, keep: string): TriggerBook {
  const ids = Object.keys(book)
  if (ids.length <= MAX_SESSIONS) return book
  const dropped = ids.find((id) => id !== keep)
  return Object.fromEntries(Object.entries(book).filter(([id]) => id !== dropped))
}

const holds = (turns: Readonly<Record<string, readonly TriggerResult[]>>, key: string) =>
  Object.values(turns).some((results) => results.some((result) => result.key === key))

export function recordTrigger(book: TriggerBook, sessionId: string, turnId: string, result: TriggerResult): TriggerBook {
  const { [sessionId]: turns = {}, ...others } = book
  if (holds(turns, result.key)) return book
  const list = [...(turns[turnId] ?? []), result].slice(-MAX_RESULTS_PER_TURN)
  return withoutOldest({ ...others, [sessionId]: { ...turns, [turnId]: list } }, sessionId)
}

const TONES: Readonly<Record<HarnessTriggerOutcome, ChipTone | undefined>> = {
  passed: "success",
  failed: "danger",
  delegated: "info",
  reminded: "info",
  rejected: "danger",
  denied: "danger",
  stopped: "warning",
  not_run: "warning",
  limit: "warning",
  unknown_script: "danger",
  digest_mismatch: "danger",
  stage_failed: "danger",
  unsupported_shell: "danger",
  delegation_refused: "danger",
}

export const outcomeTone = (outcome: HarnessTriggerOutcome) => TONES[outcome]
