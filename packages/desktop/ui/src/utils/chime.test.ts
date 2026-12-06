import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { dict as en } from "@/i18n/en"
import { DEFAULT_PREFERENCES } from "@/context/preferences/defaults"
import { TONE_SCORES } from "./chime-tones"
import { CHIME_OPTIONS, TONE_IDS, playChime, resolveTone } from "./chime"

type Recorded = { started: number[]; stopped: number[]; disconnected: number }

function fakeAudioContext(log: Recorded) {
  const param = () => ({
    setValueAtTime: () => undefined,
    linearRampToValueAtTime: () => undefined,
    exponentialRampToValueAtTime: () => undefined,
  })
  const node = () => ({
    gain: param(),
    connect: (target: unknown) => target,
    disconnect: () => {
      log.disconnected += 1
    },
  })
  return class {
    state = "running"
    currentTime = 5
    destination = node()
    createGain = node
    createOscillator = () => ({
      ...node(),
      type: "sine",
      frequency: param(),
      start: (at: number) => log.started.push(at),
      stop: (at?: number) => log.stopped.push(at ?? -1),
    })
    resume = async () => undefined
  }
}

const log: Recorded = { started: [], stopped: [], disconnected: 0 }
const original = Reflect.get(globalThis, "window")

beforeAll(() => {
  Reflect.set(globalThis, "window", { AudioContext: fakeAudioContext(log) })
})

afterAll(() => {
  Reflect.set(globalThis, "window", original)
})

describe("CHIME_OPTIONS", () => {
  test("offers eight synthesised tones with translated labels", () => {
    expect(CHIME_OPTIONS.map((option) => option.id)).toEqual([
      "chime",
      "pluck",
      "ripple",
      "glass",
      "knock",
      "beacon",
      "drop",
      "buzz",
    ])
    CHIME_OPTIONS.forEach((option) => {
      expect(option.label).toBe(`chimes.tone.${option.id}`)
      expect(en[option.label]).toBeTruthy()
    })
  })

  test("every tone is short, audible and within a comfortable range", () => {
    TONE_IDS.forEach((id) => {
      const parts = TONE_SCORES[id]
      expect(parts.length).toBeGreaterThan(0)
      parts.forEach((part) => {
        expect(part.startSec + part.lengthSec).toBeLessThanOrEqual(1)
        expect(part.level).toBeGreaterThan(0)
        expect(part.level).toBeLessThanOrEqual(0.5)
        expect(part.hz).toBeGreaterThanOrEqual(100)
        expect(part.hz).toBeLessThanOrEqual(4000)
      })
    })
  })

  test("defaults point at real tones", () => {
    Object.values(DEFAULT_PREFERENCES.sounds).forEach((id) => expect(TONE_IDS).toContain(id))
  })
})

describe("resolveTone", () => {
  test("keeps a current tone id", () => {
    expect(resolveTone("glass", "chime")).toBe("glass")
  })

  test("falls back to the channel default for missing or unknown ids", () => {
    expect(resolveTone(undefined, "pluck")).toBe("pluck")
    expect(resolveTone("", "pluck")).toBe("pluck")
    expect(resolveTone("mystery", "knock")).toBe("knock")
    expect(resolveTone("staplebops-02", "drop")).toBe("drop")
  })
})

describe("playChime", () => {
  test("does nothing for an unknown tone", () => {
    expect(playChime(undefined)).toBeUndefined()
    expect(playChime("alert-01")).toBeUndefined()
  })

  test("schedules one oscillator per note after the current time and stops them on request", () => {
    const startedBefore = log.started.length
    const stoppedBefore = log.stopped.length
    const stop = playChime("ripple")
    const started = log.started.slice(startedBefore)
    expect(started).toHaveLength(TONE_SCORES.ripple.length)
    started.forEach((at) => expect(at).toBeGreaterThan(5))
    expect(log.stopped.length - stoppedBefore).toBe(TONE_SCORES.ripple.length)
    stop?.()
    expect(log.stopped.length - stoppedBefore).toBe(TONE_SCORES.ripple.length * 2)
    expect(log.disconnected).toBeGreaterThan(0)
  })
})
