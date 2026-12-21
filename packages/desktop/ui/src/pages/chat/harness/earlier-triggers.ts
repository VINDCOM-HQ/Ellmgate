import type { Timestamp, TriggerResult as StoredTriggerResult } from "@ellmgate-ai/sdk"
import { triggerResult, type TriggerResult } from "./trigger-results"

export type StoredTrigger = StoredTriggerResult

export type TurnAnchor = { readonly id: string; readonly createdAt: number }

export type EarlierTrigger = {
  readonly result: TriggerResult
  readonly createdAt: number
  readonly messageId: string | undefined
}

export type TurnResults = Readonly<Record<string, readonly TriggerResult[]>>

type ShownMessage = { readonly id: string; readonly role: "user" | "assistant"; readonly parentId?: string }

export const turnAnchors = (turns: readonly { readonly id: string; readonly createdAt: Timestamp }[]): TurnAnchor[] =>
  turns.map((turn) => ({ id: turn.id, createdAt: Date.parse(turn.createdAt) }))

export function turnOfMessageIn(messages: readonly ShownMessage[], messageId: string): string | undefined {
  const message = messages.find((entry) => entry.id === messageId)
  return message?.role === "assistant" ? message.parentId : message?.id
}

const sortableTime = (millis: number) => (Number.isNaN(millis) ? Number.NEGATIVE_INFINITY : millis)

export function earlierTriggers(stored: readonly StoredTrigger[]): EarlierTrigger[] {
  return stored
    .map((entry) => ({
      result: triggerResult(entry),
      createdAt: Date.parse(entry.createdAt),
      messageId: entry.messageId,
    }))
    .toSorted((a, b) => sortableTime(a.createdAt) - sortableTime(b.createdAt))
}

function turnAt(turns: readonly TurnAnchor[], createdAt: number): string | undefined {
  return turns.findLast((turn) => turn.createdAt <= createdAt)?.id
}

function turnOf(
  entry: EarlierTrigger,
  turns: readonly TurnAnchor[],
  turnOfMessage: (messageId: string) => string | undefined,
): string | undefined {
  const byMessage = entry.messageId ? turnOfMessage(entry.messageId) : undefined
  const shown = byMessage && turns.some((turn) => turn.id === byMessage)
  return shown ? byMessage : turnAt(turns, entry.createdAt)
}

const filed = (book: TurnResults, turnId: string, results: readonly TriggerResult[]): TurnResults =>
  results.length === 0 ? book : { ...book, [turnId]: [...(book[turnId] ?? []), ...results] }

export function placeEarlier(
  earlier: readonly EarlierTrigger[],
  turns: readonly TurnAnchor[],
  turnOfMessage: (messageId: string) => string | undefined,
): TurnResults {
  return earlier.reduce<TurnResults>((placed, entry) => {
    const turnId = turnOf(entry, turns, turnOfMessage)
    return turnId ? filed(placed, turnId, [entry.result]) : placed
  }, {})
}

export function shownTriggers(placed: TurnResults, live: TurnResults): TurnResults {
  const listed = new Set(Object.values(placed).flatMap((results) => results.map((result) => result.key)))
  return Object.entries(live).reduce<TurnResults>(
    (shown, [turnId, results]) =>
      filed(
        shown,
        turnId,
        results.filter((result) => !listed.has(result.key)),
      ),
    placed,
  )
}
