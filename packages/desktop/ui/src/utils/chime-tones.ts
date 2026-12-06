import type { dict as englishLabels } from "@/i18n/en"

export type Waveform = "sine" | "triangle" | "square" | "sawtooth"

export type ToneNote = {
  readonly startSec: number
  readonly lengthSec: number
  readonly hz: number
  readonly endHz?: number
  readonly wave: Waveform
  readonly level: number
}

export const TONE_IDS = ["chime", "pluck", "ripple", "glass", "knock", "beacon", "drop", "buzz"] as const

export type ToneID = (typeof TONE_IDS)[number]

type ToneLabel = Extract<keyof typeof englishLabels, `chimes.tone.${ToneID}`>

export type ChimeOption = {
  readonly id: ToneID
  readonly label: ToneLabel
}

const note = (startSec: number, lengthSec: number, hz: number, wave: Waveform, level: number, endHz?: number) =>
  ({ startSec, lengthSec, hz, wave, level, endHz }) satisfies ToneNote

export const TONE_SCORES: Readonly<Record<ToneID, readonly ToneNote[]>> = {
  chime: [note(0, 0.5, 784, "sine", 0.32), note(0.11, 0.62, 1175, "sine", 0.26)],
  pluck: [note(0, 0.22, 523.25, "triangle", 0.4), note(0, 0.12, 1046.5, "sine", 0.1)],
  ripple: [
    note(0, 0.14, 659.25, "triangle", 0.28),
    note(0.07, 0.14, 830.6, "triangle", 0.26),
    note(0.14, 0.24, 987.75, "triangle", 0.24),
  ],
  glass: [note(0, 0.9, 1568, "sine", 0.2), note(0, 0.6, 3136, "sine", 0.06), note(0.02, 0.8, 2349, "sine", 0.05)],
  knock: [note(0, 0.09, 196, "sine", 0.5, 150), note(0.13, 0.09, 185, "sine", 0.45, 140)],
  beacon: [note(0, 0.16, 880, "sine", 0.3), note(0.22, 0.16, 880, "sine", 0.3)],
  drop: [note(0, 0.34, 698.5, "triangle", 0.34, 349.25)],
  buzz: [note(0, 0.12, 233, "square", 0.12), note(0.17, 0.16, 220, "square", 0.12)],
}

export const CHIME_OPTIONS: readonly ChimeOption[] = TONE_IDS.map((id) => ({ id, label: `chimes.tone.${id}` }))

export const isToneID = (candidate: string | undefined): candidate is ToneID =>
  typeof candidate === "string" && (TONE_IDS as readonly string[]).includes(candidate)

export function resolveTone(saved: string | undefined, fallback: ToneID): ToneID {
  return isToneID(saved) ? saved : fallback
}
