import { TONE_SCORES, isToneID, type ToneNote } from "./chime-tones"

export { CHIME_OPTIONS, TONE_IDS, resolveTone, type ChimeOption, type ToneID } from "./chime-tones"

const ATTACK_SEC = 0.006
const RELEASE_PAD_SEC = 0.02
const LEAD_IN_SEC = 0.01
const SILENT_LEVEL = 0.0001

const shared = { context: undefined as AudioContext | undefined }

function audioContext(): AudioContext | undefined {
  if (shared.context) return shared.context
  if (typeof window === "undefined" || typeof window.AudioContext !== "function") return undefined
  shared.context = new window.AudioContext()
  return shared.context
}

function scheduleNote(context: AudioContext, output: AudioNode, part: ToneNote, origin: number) {
  const start = origin + part.startSec
  const end = start + part.lengthSec
  const oscillator = context.createOscillator()
  const envelope = context.createGain()
  oscillator.type = part.wave
  oscillator.frequency.setValueAtTime(part.hz, start)
  if (part.endHz) oscillator.frequency.exponentialRampToValueAtTime(part.endHz, end)
  envelope.gain.setValueAtTime(SILENT_LEVEL, start)
  envelope.gain.linearRampToValueAtTime(part.level, start + ATTACK_SEC)
  envelope.gain.exponentialRampToValueAtTime(SILENT_LEVEL, end)
  oscillator.connect(envelope).connect(output)
  oscillator.start(start)
  oscillator.stop(end + RELEASE_PAD_SEC)
  return oscillator
}

export function playChime(id: string | undefined) {
  if (!isToneID(id)) return undefined
  const context = audioContext()
  if (!context) return undefined
  if (context.state === "suspended") context.resume().catch(() => undefined)
  const output = context.createGain()
  output.connect(context.destination)
  const origin = context.currentTime + LEAD_IN_SEC
  const oscillators = TONE_SCORES[id].map((part) => scheduleNote(context, output, part, origin))
  return () => {
    oscillators.forEach((oscillator) => oscillator.stop())
    output.disconnect()
  }
}
