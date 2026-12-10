import type { ToolCallFailed, TurnErrorCode } from "./generated/types.gen.js"

export const REFUSAL_TEXT_LIMIT = 400
const SCANNED_UNITS = 65_536
const ELLIPSIS = "…"

const ESC = 0x1b
const BEL = 0x07
const C1_CSI = 0x9b
const C1_OSC = 0x9d
const C1_STRING_STARTS: readonly number[] = [0x90, 0x98, C1_OSC, 0x9e, 0x9f]
const CSI_OPEN = 0x5b
const STRING_OPENS: readonly number[] = [0x50, 0x58, 0x5d, 0x5e, 0x5f]
const SPACE = 0x20
const DIRECTION_CONTROLS: readonly number[] = [0x061c, 0x200e, 0x200f]

const isControl = (point: number) =>
  point < SPACE || (point >= 0x7f && point <= 0x9f) || (point >= 0xd800 && point <= 0xdfff)

const isDirectionControl = (point: number) =>
  DIRECTION_CONTROLS.includes(point) || (point >= 0x202a && point <= 0x202e) || (point >= 0x2066 && point <= 0x2069)

const isCsiFinal = (point: number) => point >= 0x40 && point <= 0x7e
const isStringStop = (point: number) => point === BEL || point === ESC || point === 0x9c

function indexFrom(points: readonly number[], from: number, matches: (point: number) => boolean): number {
  for (let index = from; index < points.length; index += 1) {
    if (matches(points[index] ?? SPACE)) return index
  }
  return -1
}

function csiEnd(points: readonly number[], from: number): number {
  const final = indexFrom(points, from, isCsiFinal)
  return final === -1 ? points.length : final + 1
}

function stringEnd(points: readonly number[], from: number): number {
  const stop = indexFrom(points, from, isStringStop)
  if (stop === -1) return points.length
  return points[stop] === ESC ? Math.min(stop + 2, points.length) : stop + 1
}

function escapeEnd(points: readonly number[], start: number): number {
  const lead = points[start]
  if (lead === C1_CSI) return csiEnd(points, start + 1)
  if (lead !== undefined && C1_STRING_STARTS.includes(lead)) return stringEnd(points, start + 1)
  const next = points[start + 1]
  if (next === CSI_OPEN) return csiEnd(points, start + 2)
  if (next !== undefined && STRING_OPENS.includes(next)) return stringEnd(points, start + 2)
  return Math.min(start + 2, points.length)
}

const startsEscape = (point: number) => point === ESC || point === C1_CSI || C1_STRING_STARTS.includes(point)

function visiblePoints(points: readonly number[]): number[] {
  const kept: number[] = []
  let index = 0
  while (index < points.length) {
    const point = points[index] ?? SPACE
    if (startsEscape(point)) {
      index = escapeEnd(points, index)
      continue
    }
    if (!isDirectionControl(point)) kept.push(isControl(point) ? SPACE : point)
    index += 1
  }
  return kept
}

function capped(text: string, limit: number): string {
  const characters = Array.from(text)
  if (characters.length <= limit) return text
  return `${characters.slice(0, limit).join("").trimEnd()}${ELLIPSIS}`
}

export function plainRefusalText(raw: string | null | undefined, limit = REFUSAL_TEXT_LIMIT): string | undefined {
  if (!raw) return undefined
  const points = Array.from(raw.slice(0, SCANNED_UNITS), (character) => character.codePointAt(0) ?? SPACE)
  const text = visiblePoints(points)
    .map((point) => String.fromCodePoint(point))
    .join("")
    .replace(/\s+/g, " ")
    .trim()
  return text === "" ? undefined : capped(text, limit)
}

export type ToolFailureCode = ToolCallFailed["failure"]

export type ToolRefusalSource = NonNullable<ToolCallFailed["refusalSource"]>

export type ToolRefusalKind = "organisation" | "policy" | "rejected" | "dismissed"

export type ToolRefusal = {
  readonly kind: ToolRefusalKind
  readonly reason?: string
  readonly detail?: string
}

export type ToolFailureFields = {
  readonly failure?: ToolFailureCode
  readonly errorMessage?: string
  readonly feedback?: string
  readonly refusalSource?: ToolRefusalSource
  readonly policyDetail?: string
}

export const ORGANISATION_REFUSAL_TEXT = "Blocked by your organisation's policy."

function refusal(kind: ToolRefusalKind, raw: string | undefined): ToolRefusal {
  const reason = plainRefusalText(raw)
  return reason === undefined ? { kind } : { kind, reason }
}

function organisationRefusal(rawDetail: string | undefined): ToolRefusal {
  const detail = plainRefusalText(rawDetail)
  return detail === undefined ? { kind: "organisation" } : { kind: "organisation", detail }
}

function deniedRefusal(fields: ToolFailureFields): ToolRefusal {
  if (fields.refusalSource === "agent" || fields.refusalSource === "built_in") {
    return refusal("policy", fields.errorMessage)
  }
  return organisationRefusal(fields.policyDetail)
}

export function toolRefusalOf(fields: ToolFailureFields): ToolRefusal | undefined {
  switch (fields.failure) {
    case "permission_denied":
    case "policy_denied":
      return deniedRefusal(fields)
    case "permission_rejected":
      return refusal("rejected", fields.feedback)
    case "question_dismissed":
      return { kind: "dismissed" }
    default:
      return undefined
  }
}

export const POLICY_REFUSAL_TEXT = {
  rate_limited: "Your organisation's rate limit was reached. Wait a minute, then try again.",
  quota_exceeded:
    "You have reached a usage limit set by your organisation. Wait for it to reset, or ask your administrator to raise it.",
  budget_exceeded: "Your organisation's budget for this period has been used up. Ask your administrator to raise it.",
  model_not_available: "Your organisation does not allow this model for you. Choose another model.",
  tool_denied:
    "Your organisation's policy does not allow a tool this turn needed. Ask your administrator if you need it.",
  dlp_blocked:
    "Your organisation's data protection policy blocked this message. Remove the sensitive text and try again.",
  content_policy_blocked: "Your organisation's content policy blocked this prompt. Change the prompt and try again.",
  mcp_tool_timeout:
    "An MCP tool did not answer within the time your organisation allows for its server. Try again shortly.",
  config_offline_expired:
    "This device has been out of contact with your organisation for longer than its settings allow. Reconnect to your organisation's network, then try again.",
} as const satisfies Partial<Record<TurnErrorCode, string>>

export type PolicyRefusalCode = keyof typeof POLICY_REFUSAL_TEXT

export const TURN_REFUSAL_FALLBACK_TEXT = "The agent reported an error."

export function isPolicyRefusalCode(code: string): code is PolicyRefusalCode {
  return Object.hasOwn(POLICY_REFUSAL_TEXT, code)
}

export function policyRefusalText(code: string): string | undefined {
  return isPolicyRefusalCode(code) ? POLICY_REFUSAL_TEXT[code] : undefined
}

export function renderTurnRefusal(error: { readonly code: string; readonly message?: string }): string {
  return plainRefusalText(error.message) ?? policyRefusalText(error.code) ?? TURN_REFUSAL_FALLBACK_TEXT
}
