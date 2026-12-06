import z from "zod"
import { TURN_EVENT_NAMES, TURN_NOTICE_SUFFIX, TurnEvent } from "./schemas.gen"

export const TurnFrame = z.strictObject({ event: z.string(), data: z.string() })
export type TurnFrame = z.infer<typeof TurnFrame>

export type TurnFrameDecode =
  | { ok: true; event: TurnEvent }
  | { ok: false; reason: "unknown_event" | "invalid_data" | "skipped_notice" }

const KNOWN: ReadonlySet<string> = new Set(TURN_EVENT_NAMES)

export const TURN_TERMINAL_EVENTS = [
  "turn.finished",
  "turn.failed",
] as const satisfies readonly (typeof TURN_EVENT_NAMES)[number][]

const NOTICE_TOPIC_SEGMENT = /^[a-z][a-z_]*$/

export function isTurnNoticeEvent(name: string): boolean {
  if (!name.endsWith(TURN_NOTICE_SUFFIX)) return false
  return name
    .slice(0, -TURN_NOTICE_SUFFIX.length)
    .split(".")
    .every((segment) => NOTICE_TOPIC_SEGMENT.test(segment))
}

function parseJson(raw: string): { ok: true; value: unknown } | { ok: false } {
  try {
    return { ok: true, value: JSON.parse(raw) }
  } catch {
    return { ok: false }
  }
}

function decodeListed(frame: TurnFrame): TurnFrameDecode {
  if (!KNOWN.has(frame.event)) return { ok: false, reason: "unknown_event" }
  const data = parseJson(frame.data)
  if (!data.ok) return { ok: false, reason: "invalid_data" }
  const parsed = TurnEvent.safeParse({ event: frame.event, data: data.value })
  return parsed.success ? { ok: true, event: parsed.data } : { ok: false, reason: "invalid_data" }
}

export function decodeTurnFrame(frame: TurnFrame): TurnFrameDecode {
  const decoded = decodeListed(frame)
  if (decoded.ok || !isTurnNoticeEvent(frame.event)) return decoded
  return { ok: false, reason: "skipped_notice" }
}
