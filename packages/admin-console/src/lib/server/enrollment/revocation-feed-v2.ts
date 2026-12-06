import type { UserKeyDocuments } from "@vindcom/platform-core/enrollment/user-key-documents"
import { nowMs as consoleNowMs } from "@vindcom/admin-console-core/clock"
import {
  decodeFeedCursor,
  encodeFeedCursor,
  FEED_STREAMS,
  streamOfKind,
  type FeedCursor,
  type FeedStream,
  type StreamPosition,
  type StreamState,
} from "#lib/server/enrollment/revocation-feed-cursor.ts"
import {
  FEED_OVERLAP_SECONDS,
  FEED_SOURCES,
  type Lower,
  type Positioned,
  type SourceRange,
} from "#lib/server/enrollment/revocation-feed-sources.ts"

export { FEED_OVERLAP_SECONDS }

export type CursorV2 = FeedCursor

export function encodeFeedCursorV2(position: CursorV2): string {
  return encodeFeedCursor(position)
}

export function decodeFeedCursorV2(cursor: string): CursorV2 | null {
  return decodeFeedCursor(cursor)
}

export const MAX_TRAILING_ENTRIES = 100
export const MAX_SINCE_AGE_SECONDS = 93_600

const SINCE_PATTERN = /^([0-9]{4})-([0-9]{2})-([0-9]{2})T([0-9]{2}):([0-9]{2}):([0-9]{2})(\.[0-9]{1,3})?Z$/

export function parseFeedSince(value: string, nowMs: number): Date | null {
  const match = SINCE_PATTERN.exec(value)
  if (!match) return null
  const at = new Date(value)
  if (Number.isNaN(at.getTime())) return null
  const [year, month, day, hour, minute, second] = match.slice(1, 7).map(Number)
  const exact =
    at.getUTCFullYear() === year &&
    at.getUTCMonth() + 1 === month &&
    at.getUTCDate() === day &&
    at.getUTCHours() === hour &&
    at.getUTCMinutes() === minute &&
    at.getUTCSeconds() === second
  const inWindow = at.getTime() <= nowMs && at.getTime() >= nowMs - MAX_SINCE_AGE_SECONDS * 1000
  return exact && inWindow ? at : null
}

function compare(left: Positioned, right: Positioned): number {
  const time = left.t.getTime() - right.t.getTime()
  if (time !== 0) return time
  if (left.kind !== right.kind) return left.kind < right.kind ? -1 : 1
  return left.id < right.id ? -1 : left.id > right.id ? 1 : 0
}

function positionOf(item: Positioned): StreamPosition {
  return { t: item.t.toISOString(), k: item.kind, id: item.id }
}

function servedStreams(includeBot: boolean): readonly FeedStream[] {
  return FEED_STREAMS.filter((stream) => includeBot || stream !== "bot")
}

function floorLower(floor: string | null): Lower {
  return floor ? { from: floor } : null
}

type Page = {
  readonly tenantId: string
  readonly after: CursorV2 | null
  readonly floor: string | null
  readonly consoleSettledBeforeMs: number
}

function replayRange(page: Page, state: StreamState): SourceRange {
  const lower: Lower = state.settled ? { after: state.settled } : floorLower(page.floor)
  return { lower, upTo: state.fresh }
}

function freshRange(page: Page, stream: FeedStream): SourceRange {
  const state = page.after?.streams[stream]
  return { lower: state ? { after: state.fresh } : floorLower(page.floor), upTo: null }
}

type StreamRead = { readonly stream: FeedStream; readonly rows: readonly Positioned[] }

async function readReplay(page: Page, streams: readonly FeedStream[], depth: number): Promise<StreamRead[]> {
  return Promise.all(
    streams.map(async (stream) => {
      const state = page.after?.streams[stream]
      if (!state || depth <= 0) return { stream, rows: [] }
      const rows = await FEED_SOURCES[stream]({
        tenantId: page.tenantId,
        range: replayRange(page, state),
        limit: depth,
        direction: "oldest",
        consoleSettledBeforeMs: page.consoleSettledBeforeMs,
      })
      return { stream, rows }
    }),
  )
}

function takeByRank(reads: readonly StreamRead[], cap: number): Positioned[] {
  const depth = Math.max(0, ...reads.map((read) => read.rows.length))
  return Array.from({ length: depth }, (_, rank) => reads.flatMap((read) => read.rows.slice(rank, rank + 1)))
    .flat()
    .slice(0, cap)
}

async function readFresh(page: Page, streams: readonly FeedStream[], limit: number): Promise<Positioned[]> {
  const reads = await Promise.all(
    streams.map((stream) =>
      FEED_SOURCES[stream]({
        tenantId: page.tenantId,
        range: freshRange(page, stream),
        limit,
        direction: "oldest",
        consoleSettledBeforeMs: page.consoleSettledBeforeMs,
      }),
    ),
  )
  return reads.flat().sort(compare).slice(0, limit)
}

function ofStream(items: readonly Positioned[], stream: FeedStream): Positioned[] {
  return items.filter((item) => streamOfKind(item.kind) === stream)
}

type Settling = { readonly settled: StreamPosition | undefined; readonly blocked: boolean }

function settledPrefix(start: StreamPosition | undefined, items: readonly Positioned[]): Settling {
  return items.reduce<Settling>(
    (state, item) =>
      state.blocked || !item.settled ? { ...state, blocked: true } : { settled: positionOf(item), blocked: false },
    { settled: start, blocked: false },
  )
}

type StreamOutcome = {
  readonly previous: StreamState | undefined
  readonly replayRead: readonly Positioned[]
  readonly replayDelivered: readonly Positioned[]
  readonly freshDelivered: readonly Positioned[]
  readonly replayDepth: number
}

function nextState(outcome: StreamOutcome): StreamState | undefined {
  const last = outcome.freshDelivered.at(-1)
  const fresh = last ? positionOf(last) : outcome.previous?.fresh
  if (!fresh) return undefined
  const replayed = settledPrefix(outcome.previous?.settled, outcome.replayDelivered)
  const replayComplete =
    !outcome.previous ||
    (!replayed.blocked &&
      outcome.replayDelivered.length === outcome.replayRead.length &&
      outcome.replayRead.length < outcome.replayDepth)
  const settled = replayComplete ? settledPrefix(replayed.settled, outcome.freshDelivered).settled : replayed.settled
  return settled ? { fresh, settled } : { fresh }
}

type Replayed = {
  readonly reads: readonly StreamRead[]
  readonly delivered: readonly Positioned[]
  readonly depth: number
}

function nextCursor(
  page: Page,
  streams: readonly FeedStream[],
  replay: Replayed,
  fresh: readonly Positioned[],
): CursorV2 | null {
  const states = streams.flatMap((stream) => {
    const state = nextState({
      previous: page.after?.streams[stream],
      replayRead: replay.reads.find((read) => read.stream === stream)?.rows ?? [],
      replayDelivered: ofStream(replay.delivered, stream),
      freshDelivered: ofStream(fresh, stream),
      replayDepth: replay.depth,
    })
    return state ? [[stream, state] as const] : []
  })
  const next: CursorV2 = { floor: page.floor, streams: { ...page.after?.streams, ...Object.fromEntries(states) } }
  if (!page.after) return fresh.length === 0 ? null : next
  return encodeFeedCursor(next) === encodeFeedCursor(page.after) ? null : next
}

export async function listRevocationsV2(input: {
  readonly tenantId: string
  readonly after: CursorV2 | null
  readonly since?: Date
  readonly limit: number
  readonly includeBot?: boolean
}): Promise<{ readonly entries: UserKeyDocuments.RevocationEntryV2[]; readonly last: CursorV2 | null }> {
  const streams = servedStreams(input.includeBot === true)
  const page: Page = {
    tenantId: input.tenantId,
    after: input.after,
    floor: input.after ? input.after.floor : (input.since?.toISOString() ?? null),
    consoleSettledBeforeMs: consoleNowMs() - FEED_OVERLAP_SECONDS * 1000,
  }
  const replayDepth = input.after ? Math.min(MAX_TRAILING_ENTRIES, Math.max(1, Math.floor(input.limit / 2))) : 0
  const replayReads = await readReplay(page, streams, replayDepth)
  const replayed = takeByRank(replayReads, Math.max(replayDepth, input.limit - 1))
  const fresh = await readFresh(page, streams, Math.max(1, input.limit - replayed.length))
  const entries = [...replayed, ...fresh].sort(compare).map((item) => item.entry)
  return {
    entries,
    last: nextCursor(page, streams, { reads: replayReads, delivered: replayed, depth: replayDepth }, fresh),
  }
}
