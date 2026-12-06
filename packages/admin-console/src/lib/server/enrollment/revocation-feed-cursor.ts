import { z } from "zod"
import { EnrollmentProtocol } from "@vindcom/platform-core/enrollment/protocol"
import { UserKeyDocuments } from "@vindcom/platform-core/enrollment/user-key-documents"

export const FeedKind = z.enum([
  "bot_epoch",
  "bot_host",
  "bot_replica",
  "enrollment",
  "user_credentials",
  "user_key",
  "user_offboarded",
])
export type FeedKind = z.infer<typeof FeedKind>

export const FEED_STREAMS = ["bot", "enrollment", "user_credentials", "user_key"] as const
export type FeedStream = (typeof FEED_STREAMS)[number]

const BOT_KINDS: readonly FeedKind[] = UserKeyDocuments.BOT_ENTRY_KINDS

export function streamOfKind(kind: FeedKind): FeedStream {
  if (BOT_KINDS.includes(kind)) return "bot"
  if (kind === "enrollment" || kind === "user_credentials" || kind === "user_key") return kind
  throw new Error("The revocation feed kind has no stream")
}

const StreamPosition = z.strictObject({ t: z.string().datetime(), k: FeedKind, id: z.string().uuid() })
export type StreamPosition = z.infer<typeof StreamPosition>

export function comparePositions(left: StreamPosition, right: StreamPosition): number {
  const time = new Date(left.t).getTime() - new Date(right.t).getTime()
  if (time !== 0) return time
  if (left.k !== right.k) return left.k < right.k ? -1 : 1
  return left.id < right.id ? -1 : left.id > right.id ? 1 : 0
}

const StreamState = z
  .strictObject({ fresh: StreamPosition, settled: StreamPosition.optional() })
  .refine((state) => state.settled === undefined || comparePositions(state.settled, state.fresh) <= 0)
export type StreamState = z.infer<typeof StreamState>

const Streams = z
  .strictObject({
    bot: StreamState.optional(),
    enrollment: StreamState.optional(),
    user_credentials: StreamState.optional(),
    user_key: StreamState.optional(),
  })
  .refine((streams) =>
    FEED_STREAMS.every((stream) => {
      const state = streams[stream]
      return (
        state === undefined ||
        [state.fresh, state.settled].every((position) => position === undefined || streamOfKind(position.k) === stream)
      )
    }),
  )

export const FeedCursor = z.strictObject({ floor: z.string().datetime().nullable(), streams: Streams })
export type FeedCursor = z.infer<typeof FeedCursor>

const FORMAT = 3
const FLOOR_FLAG = 1
const FRESH_FLAGS: Readonly<Record<FeedStream, number>> = { bot: 2, enrollment: 4, user_credentials: 8, user_key: 16 }
const SETTLED_FLAGS: Readonly<Record<FeedStream, number>> = { bot: 1, enrollment: 2, user_credentials: 4, user_key: 8 }
const KNOWN_FRESH_FLAGS = FLOOR_FLAG | 2 | 4 | 8 | 16
const KNOWN_SETTLED_FLAGS = 1 | 2 | 4 | 8
const HEADER_BYTES = 3
const TIME_BYTES = 6
const ID_BYTES = 16
const MAX_TIME_MS = 2 ** 48 - 1

function timeBytes(iso: string): Buffer {
  const bytes = Buffer.alloc(TIME_BYTES)
  bytes.writeUIntBE(new Date(iso).getTime(), 0, TIME_BYTES)
  return bytes
}

function idBytes(id: string): Buffer {
  return Buffer.from(id.replaceAll("-", ""), "hex")
}

function positionBytes(stream: FeedStream, position: StreamPosition): Buffer {
  const parts = [timeBytes(position.t), idBytes(position.id)]
  return Buffer.concat(stream === "bot" ? [...parts, Buffer.from([BOT_KINDS.indexOf(position.k)])] : parts)
}

function stateBytes(stream: FeedStream, state: StreamState): Buffer {
  const settled = state.settled ? [positionBytes(stream, state.settled)] : []
  return Buffer.concat([positionBytes(stream, state.fresh), ...settled])
}

export function encodeFeedCursor(cursor: FeedCursor): string {
  const valid = FeedCursor.parse(cursor)
  const present = FEED_STREAMS.flatMap((stream) => {
    const state = valid.streams[stream]
    return state ? [{ stream, state }] : []
  })
  const freshFlags = present.reduce(
    (bits, { stream }) => bits | FRESH_FLAGS[stream],
    valid.floor === null ? 0 : FLOOR_FLAG,
  )
  const settledFlags = present.reduce(
    (bits, { stream, state }) => (state.settled ? bits | SETTLED_FLAGS[stream] : bits),
    0,
  )
  const floor = valid.floor === null ? [] : [timeBytes(valid.floor)]
  const body = present.map(({ stream, state }) => stateBytes(stream, state))
  return Buffer.concat([Buffer.from([FORMAT, freshFlags, settledFlags]), ...floor, ...body]).toString("base64url")
}

type Reader = { readonly bytes: Buffer; readonly offset: number }
type Read<T> = { readonly value: T; readonly next: Reader } | null

function advance(reader: Reader, by: number): Reader {
  return { bytes: reader.bytes, offset: reader.offset + by }
}

function readTime(reader: Reader): Read<string> {
  if (reader.offset + TIME_BYTES > reader.bytes.length) return null
  const ms = reader.bytes.readUIntBE(reader.offset, TIME_BYTES)
  if (ms > MAX_TIME_MS) return null
  return { value: new Date(ms).toISOString(), next: advance(reader, TIME_BYTES) }
}

function readId(reader: Reader): Read<string> {
  if (reader.offset + ID_BYTES > reader.bytes.length) return null
  const hex = reader.bytes.subarray(reader.offset, reader.offset + ID_BYTES).toString("hex")
  const value = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
  return { value, next: advance(reader, ID_BYTES) }
}

function readKind(stream: FeedStream, reader: Reader): Read<FeedKind> {
  if (stream !== "bot") return { value: stream, next: reader }
  const index = reader.bytes[reader.offset]
  const kind = index === undefined ? undefined : BOT_KINDS[index]
  return kind === undefined ? null : { value: kind, next: advance(reader, 1) }
}

function readPosition(stream: FeedStream, reader: Reader): Read<StreamPosition> {
  const time = readTime(reader)
  const id = time && readId(time.next)
  const kind = id && readKind(stream, id.next)
  return time && id && kind ? { value: { t: time.value, k: kind.value, id: id.value }, next: kind.next } : null
}

function readState(stream: FeedStream, settledFlags: number, reader: Reader): Read<StreamState> {
  const fresh = readPosition(stream, reader)
  if (!fresh) return null
  if ((settledFlags & SETTLED_FLAGS[stream]) === 0) return { value: { fresh: fresh.value }, next: fresh.next }
  const settled = readPosition(stream, fresh.next)
  return settled ? { value: { fresh: fresh.value, settled: settled.value }, next: settled.next } : null
}

type Decoded = { readonly streams: FeedCursor["streams"]; readonly reader: Reader }

function readStreams(freshFlags: number, settledFlags: number, start: Reader): Decoded | null {
  return FEED_STREAMS.reduce<Decoded | null>(
    (decoded, stream) => {
      if (!decoded || (freshFlags & FRESH_FLAGS[stream]) === 0) return decoded
      const state = readState(stream, settledFlags, decoded.reader)
      return state ? { streams: { ...decoded.streams, [stream]: state.value }, reader: state.next } : null
    },
    { streams: {}, reader: start },
  )
}

function flagsAreKnown(freshFlags: number, settledFlags: number): boolean {
  if ((freshFlags & ~KNOWN_FRESH_FLAGS) !== 0 || (settledFlags & ~KNOWN_SETTLED_FLAGS) !== 0) return false
  return FEED_STREAMS.every(
    (stream) => (settledFlags & SETTLED_FLAGS[stream]) === 0 || (freshFlags & FRESH_FLAGS[stream]) !== 0,
  )
}

function decodeBytes(bytes: Buffer): FeedCursor | null {
  const [format, freshFlags, settledFlags] = [bytes[0], bytes[1], bytes[2]]
  if (format !== FORMAT || freshFlags === undefined || settledFlags === undefined) return null
  if (!flagsAreKnown(freshFlags, settledFlags)) return null
  const start: Reader = { bytes, offset: HEADER_BYTES }
  const floor: Read<string | null> = (freshFlags & FLOOR_FLAG) === 0 ? { value: null, next: start } : readTime(start)
  const decoded = floor && readStreams(freshFlags, settledFlags, floor.next)
  if (!floor || !decoded || decoded.reader.offset !== bytes.length) return null
  const parsed = FeedCursor.safeParse({ floor: floor.value, streams: decoded.streams })
  return parsed.success ? parsed.data : null
}

export function decodeFeedCursor(cursor: string): FeedCursor | null {
  if (!EnrollmentProtocol.FeedCursor.safeParse(cursor).success) return null
  const bytes = Buffer.from(cursor, "base64url")
  if (bytes.toString("base64url") !== cursor) return null
  return decodeBytes(bytes)
}
