import type { EnrollmentAdoption } from "@vindcom/platform-core/schemas/enrollment-adoption"
import type { EnrollmentToken } from "@vindcom/platform-core/schemas/enrollment-token"
import { decodePageCursor, encodePageCursor } from "#lib/server/paginate.ts"

const MICROSECOND_INSTANT = /^([0-9]{4})-([0-9]{2})-([0-9]{2})T([0-9]{2}):([0-9]{2}):([0-9]{2})\.[0-9]{6}Z$/
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export type ActivationCursorPosition = { readonly t: string; readonly id: string }

export type ActivationFilters = {
  readonly tokenId?: string
  readonly status?: EnrollmentToken.ActivationStatus
  readonly attestation?: EnrollmentToken.AttestationState
}

export function activationFilterKey(filters: ActivationFilters): string {
  return [filters.status ?? "", filters.tokenId ?? "", filters.attestation ?? ""].join("|")
}

function realInstant(value: string): boolean {
  const match = MICROSECOND_INSTANT.exec(value)
  if (!match) return false
  const [year, month, day, hour, minute, second] = match.slice(1, 7).map(Number)
  const at = new Date(Date.UTC(year, month - 1, day, hour, minute, second))
  return (
    at.getUTCFullYear() === year &&
    at.getUTCMonth() === month - 1 &&
    at.getUTCDate() === day &&
    at.getUTCHours() === hour &&
    at.getUTCMinutes() === minute &&
    at.getUTCSeconds() === second
  )
}

const activationKind = (filterKey: string) => `enrollment-activations:${filterKey}`
const userKind = (tier: EnrollmentAdoption.UserTier) => `enrollment-adoption-users:${tier}`

function decoded(cursor: string, kind: string): readonly [string | number, string] | null {
  try {
    return decodePageCursor(cursor, kind)
  } catch {
    return null
  }
}

export function encodeActivationCursor(filterKey: string, position: ActivationCursorPosition): string {
  return encodePageCursor(activationKind(filterKey), [position.t, position.id])
}

export function decodeActivationCursor(cursor: string, filterKey: string): ActivationCursorPosition | null {
  const key = decoded(cursor, activationKind(filterKey))
  if (!key) return null
  const [t, id] = key
  return typeof t === "string" && realInstant(t) && UUID.test(id) ? { t, id } : null
}

export function encodeUserCursor(tier: EnrollmentAdoption.UserTier, userId: string): string {
  return encodePageCursor(userKind(tier), [userId, userId])
}

export function decodeUserCursor(cursor: string, tier: EnrollmentAdoption.UserTier): string | null {
  const key = decoded(cursor, userKind(tier))
  if (!key) return null
  const [first, id] = key
  return first === id && UUID.test(id) ? id : null
}
