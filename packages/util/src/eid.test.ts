import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { z } from "zod"
import {
  AnyEidSchema,
  createEidMinter,
  Eid,
  EID_ALPHABET,
  EID_FORMAT,
  EID_LENGTH,
  EID_MAX_RANDOM,
  EID_MAX_SEQUENCE,
  EID_MAX_TIME_MS,
  EID_TAGS,
  EidKindSchema,
  eidSchema,
  eidTimeMs,
  encodeEid,
  isEid,
  nextEidStamp,
  parseEid,
  type EidStamp,
} from "./eid"

const StampVector = z.object({ timeMs: z.number().int(), sequence: z.number().int() })

const VectorsSchema = z.strictObject({
  format: z.string(),
  alphabet: z.string(),
  tags: z.record(z.string(), z.string()),
  maxTimeMs: z.number().int(),
  maxSequence: z.number().int(),
  encode: z.array(
    z.strictObject({
      tag: z.string(),
      timeMs: z.number().int(),
      sequence: z.number().int(),
      random: z.string().regex(/^[0-9a-f]{17}$/),
      id: z.string(),
    }),
  ),
  invalid: z.array(z.string()),
  clock: z.array(
    z.strictObject({
      name: z.string(),
      start: StampVector.nullable(),
      steps: z.array(
        z.strictObject({ wallMs: z.number().int(), timeMs: z.number().int(), sequence: z.number().int() }),
      ),
    }),
  ),
})

const vectors = VectorsSchema.parse(
  JSON.parse(readFileSync(new URL("../../eid-rs/vectors.json", import.meta.url), "utf8")),
)

function kindForTag(tag: string) {
  return EidKindSchema.parse(Object.entries(EID_TAGS).find(([, value]) => value === tag)?.[0])
}

describe("EID1 shared vectors", () => {
  test("constants match the vectors", () => {
    expect(vectors.format).toBe(EID_FORMAT)
    expect(vectors.alphabet).toBe(EID_ALPHABET)
    expect(vectors.maxTimeMs).toBe(EID_MAX_TIME_MS)
    expect(vectors.maxSequence).toBe(EID_MAX_SEQUENCE)
    expect(vectors.tags).toEqual(EID_TAGS)
  })

  test("encode vectors round trip", () => {
    vectors.encode.forEach((vector) => {
      const kind = kindForTag(vector.tag)
      const random = BigInt(`0x${vector.random}`)
      const parts = { kind, timeMs: vector.timeMs, sequence: vector.sequence, random }
      expect(encodeEid(parts)).toBe(vector.id)
      expect(parseEid(vector.id)).toEqual(parts)
      expect(isEid(vector.id, kind)).toBe(true)
      expect(isEid(vector.id)).toBe(true)
      expect(eidTimeMs(vector.id)).toBe(vector.timeMs)
      expect(eidSchema(kind).safeParse(vector.id).success).toBe(true)
    })
  })

  test("invalid vectors are rejected", () => {
    vectors.invalid.forEach((value) => {
      expect(parseEid(value)).toBeUndefined()
      expect(isEid(value)).toBe(false)
      expect(eidTimeMs(value)).toBeUndefined()
      expect(AnyEidSchema.safeParse(value).success).toBe(false)
      EidKindSchema.options.forEach((kind) => expect(isEid(value, kind)).toBe(false))
    })
  })

  test("clock vectors replay", () => {
    vectors.clock.forEach((vector) => {
      const final = vector.steps.reduce<EidStamp | undefined>((last, step) => {
        const issued = nextEidStamp(last, step.wallMs)
        expect({ name: vector.name, ...issued }).toEqual({
          name: vector.name,
          timeMs: step.timeMs,
          sequence: step.sequence,
        })
        return issued
      }, vector.start ?? undefined)
      expect(final).toBeDefined()
    })
  })
})

describe("Eid.mint", () => {
  test("mints every kind in the EID1 shape", () => {
    EidKindSchema.options.forEach((kind) => {
      const value = Eid.mint(kind)
      expect(value).toHaveLength(EID_LENGTH)
      expect(value.startsWith(`${EID_TAGS[kind]}_`)).toBe(true)
      expect(Eid.isEid(value, kind)).toBe(true)
      expect(Eid.parse(value)?.kind).toBe(kind)
    })
  })

  test("time field is close to wall time", () => {
    const before = Date.now()
    const value = Eid.mint("message")
    const after = Date.now()
    const time = Eid.timeMs(value) ?? -1
    expect(time).toBeGreaterThanOrEqual(before)
    expect(time).toBeLessThanOrEqual(after + 1)
  })

  test("lexical order equals mint order", () => {
    const minted = Array.from({ length: 50_000 }, () => Eid.mint("block"))
    expect(minted.every((value, index) => index === 0 || minted[index - 1] < value)).toBe(true)
    expect(new Set(minted).size).toBe(minted.length)
  })

  test("monotonic within one millisecond and across a backwards clock", () => {
    const times = [1000, 1000, 1000, 900, 800, 1001]
    const clock = { index: 0 }
    const minter = createEidMinter({
      now: () => times[Math.min(clock.index++, times.length - 1)],
      random: () => 0n,
    })
    const minted = times.map(() => minter.mint("message"))
    expect(minted.every((value, index) => index === 0 || minted[index - 1] < value)).toBe(true)
    expect(minted.map((value) => [parseEid(value)?.timeMs, parseEid(value)?.sequence])).toEqual([
      [1000, 0],
      [1000, 1],
      [1000, 2],
      [1000, 3],
      [1000, 4],
      [1001, 0],
    ])
  })

  test("sequence overflow carries into the next millisecond", () => {
    const minter = createEidMinter({ now: () => 2000, start: { timeMs: 2000, sequence: EID_MAX_SEQUENCE } })
    expect(minter.issue()).toEqual({ timeMs: 2001, sequence: 0 })
    expect(minter.issue()).toEqual({ timeMs: 2001, sequence: 1 })
  })

  test("random source is masked to 65 bits", () => {
    const minter = createEidMinter({ now: () => 5, random: () => (1n << 80n) - 1n })
    expect(parseEid(minter.mint("toolCall"))?.random).toBe(EID_MAX_RANDOM)
  })

  test("wall time is clamped into range", () => {
    expect(nextEidStamp(undefined, Number.NaN)).toEqual({ timeMs: 0, sequence: 0 })
    expect(nextEidStamp(undefined, -5)).toEqual({ timeMs: 0, sequence: 0 })
    expect(nextEidStamp(undefined, Number.MAX_SAFE_INTEGER)).toEqual({ timeMs: EID_MAX_TIME_MS, sequence: 0 })
    expect(nextEidStamp({ timeMs: EID_MAX_TIME_MS, sequence: EID_MAX_SEQUENCE }, EID_MAX_TIME_MS)).toEqual({
      timeMs: EID_MAX_TIME_MS,
      sequence: EID_MAX_SEQUENCE,
    })
  })

  test("encode rejects out of range parts", () => {
    expect(() => encodeEid({ kind: "session", timeMs: EID_MAX_TIME_MS + 1, sequence: 0, random: 0n })).toThrow()
    expect(() => encodeEid({ kind: "session", timeMs: 0, sequence: EID_MAX_SEQUENCE + 1, random: 0n })).toThrow()
    expect(() => encodeEid({ kind: "session", timeMs: 0, sequence: 0, random: EID_MAX_RANDOM + 1n })).toThrow()
    expect(() => encodeEid({ kind: "session", timeMs: 1.5, sequence: 0, random: 0n })).toThrow()
  })

  test("kind check rejects other kinds", () => {
    const value = Eid.mint("session")
    expect(isEid(value, "message")).toBe(false)
    expect(eidSchema("message").safeParse(value).success).toBe(false)
  })

  test("default minter random parts differ", () => {
    const randoms = Array.from({ length: 100 }, () => parseEid(Eid.mint("session"))?.random)
    expect(new Set(randoms).size).toBe(100)
  })
})
