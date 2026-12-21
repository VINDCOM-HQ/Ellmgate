import { z } from "zod"

export const EID_FORMAT = "EID1"
export const EID_ALPHABET = "0123456789abcdefghjkmnpqrstvwxyz"
export const EID_BODY_LENGTH = 26
export const EID_LENGTH = 29
export const EID_MAX_TIME_MS = 2 ** 50 - 1
export const EID_MAX_SEQUENCE = 2 ** 15 - 1
export const EID_MAX_RANDOM = (1n << 65n) - 1n

const RANDOM_BITS = 65n
const TAIL_SHIFT = 80n
const SYMBOL_BITS = 5n
const SYMBOL_MASK = 31n
const RANDOM_BYTES = 9

export const EidKindSchema = z.enum([
  "session",
  "message",
  "block",
  "approval",
  "question",
  "checkpoint",
  "terminal",
  "toolCall",
  "triggerResult",
])

export type EidKind = z.infer<typeof EidKindSchema>

export const EID_TAGS = {
  session: "sn",
  message: "mg",
  block: "bk",
  approval: "ap",
  question: "qn",
  checkpoint: "cp",
  terminal: "tm",
  toolCall: "tc",
  triggerResult: "tr",
} as const satisfies Record<EidKind, string>

export type EidTag = (typeof EID_TAGS)[EidKind]

const BODY_PATTERN = "[0-9a-hjkmnp-tv-z]{26}"
const ALL_TAGS_PATTERN = Object.values(EID_TAGS).join("|")
const ANY_EID_PATTERN = new RegExp(`^(${ALL_TAGS_PATTERN})_${BODY_PATTERN}$`)
const KIND_PATTERNS = Object.fromEntries(
  EidKindSchema.options.map((kind) => [kind, new RegExp(`^${EID_TAGS[kind]}_${BODY_PATTERN}$`)]),
) as Record<EidKind, RegExp>

export const AnyEidSchema = z.string().regex(ANY_EID_PATTERN)

export function eidSchema(kind: EidKind) {
  return z.string().regex(KIND_PATTERNS[kind])
}

export const EidStampSchema = z.object({
  timeMs: z.number().int().min(0).max(EID_MAX_TIME_MS),
  sequence: z.number().int().min(0).max(EID_MAX_SEQUENCE),
})

export type EidStamp = z.infer<typeof EidStampSchema>

export const EidPartsSchema = EidStampSchema.extend({
  kind: EidKindSchema,
  random: z.bigint().min(0n).max(EID_MAX_RANDOM),
})

export type EidParts = z.infer<typeof EidPartsSchema>

function kindForTag(tag: string): EidKind | undefined {
  return EidKindSchema.options.find((kind) => EID_TAGS[kind] === tag)
}

function encodeBody(timeMs: number, sequence: number, random: bigint): string {
  const value = (BigInt(timeMs) << TAIL_SHIFT) | (BigInt(sequence) << RANDOM_BITS) | random
  return Array.from({ length: EID_BODY_LENGTH }, (_, index) => {
    const shift = BigInt(EID_BODY_LENGTH - 1 - index) * SYMBOL_BITS
    return EID_ALPHABET[Number((value >> shift) & SYMBOL_MASK)]
  }).join("")
}

function decodeBody(body: string): bigint {
  return Array.from(body).reduce((acc, symbol) => (acc << SYMBOL_BITS) | BigInt(EID_ALPHABET.indexOf(symbol)), 0n)
}

export function encodeEid(parts: EidParts): string {
  const valid = EidPartsSchema.parse(parts)
  return `${EID_TAGS[valid.kind]}_${encodeBody(valid.timeMs, valid.sequence, valid.random)}`
}

export function parseEid(value: string): EidParts | undefined {
  if (!ANY_EID_PATTERN.test(value)) return undefined
  const kind = kindForTag(value.slice(0, 2))
  if (kind === undefined) return undefined
  const decoded = decodeBody(value.slice(3))
  return {
    kind,
    timeMs: Number(decoded >> TAIL_SHIFT),
    sequence: Number((decoded >> RANDOM_BITS) & BigInt(EID_MAX_SEQUENCE)),
    random: decoded & EID_MAX_RANDOM,
  }
}

export function isEid(value: string, kind?: EidKind): boolean {
  return kind === undefined ? ANY_EID_PATTERN.test(value) : KIND_PATTERNS[kind].test(value)
}

export function eidTimeMs(value: string): number | undefined {
  return parseEid(value)?.timeMs
}

function clampWallMs(wallMs: number): number {
  if (!Number.isFinite(wallMs) || wallMs < 0) return 0
  return Math.min(Math.floor(wallMs), EID_MAX_TIME_MS)
}

function successor(stamp: EidStamp): EidStamp {
  if (stamp.sequence < EID_MAX_SEQUENCE) return { timeMs: stamp.timeMs, sequence: stamp.sequence + 1 }
  if (stamp.timeMs < EID_MAX_TIME_MS) return { timeMs: stamp.timeMs + 1, sequence: 0 }
  return stamp
}

export function nextEidStamp(last: EidStamp | undefined, wallMs: number): EidStamp {
  const wall = clampWallMs(wallMs)
  if (last !== undefined && wall <= last.timeMs) return successor(last)
  return { timeMs: wall, sequence: 0 }
}

export function randomEidPart(): bigint {
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(RANDOM_BYTES))
  return bytes.reduce((acc, byte) => (acc << 8n) | BigInt(byte), 0n) & EID_MAX_RANDOM
}

export type EidMinterOptions = {
  readonly now?: () => number
  readonly random?: () => bigint
  readonly start?: EidStamp
}

export type EidMinter = {
  readonly mint: (kind: EidKind) => string
  readonly issue: () => EidStamp
  readonly last: () => EidStamp | undefined
}

export function createEidMinter(options: EidMinterOptions = {}): EidMinter {
  const now = options.now ?? Date.now
  const random = options.random ?? randomEidPart
  const state: { last: EidStamp | undefined } = {
    last: options.start === undefined ? undefined : EidStampSchema.parse(options.start),
  }
  const issue = (): EidStamp => {
    const stamp = nextEidStamp(state.last, now())
    state.last = stamp
    return stamp
  }
  const mint = (kind: EidKind): string => {
    const stamp = issue()
    return encodeEid({ kind, ...stamp, random: random() & EID_MAX_RANDOM })
  }
  return { mint, issue, last: () => state.last }
}

const realmMinter = createEidMinter()

export const Eid = {
  mint: (kind: EidKind): string => realmMinter.mint(kind),
  isEid,
  timeMs: eidTimeMs,
  parse: parseEid,
  encode: encodeEid,
  tags: EID_TAGS,
} as const
