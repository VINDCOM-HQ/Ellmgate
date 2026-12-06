import { EnrollmentUserKeyAdmin } from "@vindcom/platform-core/schemas/enrollment-user-key-admin"
import type { EnrollmentAdoption } from "@vindcom/platform-core/schemas/enrollment-adoption"
import type { EnrollmentToken } from "@vindcom/platform-core/schemas/enrollment-token"
import { attestationFresh } from "./device-cert"

type Tier = EnrollmentUserKeyAdmin.Tier
type TierCounts = EnrollmentUserKeyAdmin.TierCounts

export type KeySessionRow = {
  readonly userId: string | null
  readonly activationId: string
  readonly binding: EnrollmentUserKeyAdmin.Binding
  readonly attestedAt: Date | null
  readonly makThumbprint: string | null
}

export type RegistrationSessionRow = {
  readonly id: string
  readonly userId: string
  readonly activationId: string | null
  readonly activationStatus: EnrollmentToken.ActivationStatus | null
  readonly userKeyId: string | null
  readonly scope: EnrollmentToken.ActivationScope | null
}

export type DeviceSession = { readonly userId: string; readonly device: string; readonly tier: Tier }

export type SessionSummary = {
  readonly counts: TierCounts
  readonly refusedUsers: number
  readonly deviceSessions: TierCounts
}

export type UserTierRow = { readonly userId: string; readonly deviceSessions: TierCounts }

const TIER_ORDER: readonly Tier[] = ["attestedFresh", "userEnrollment", "attestedStale", "asserted", "proofLess"]
const REFUSED = new Set<Tier>(EnrollmentUserKeyAdmin.REFUSED_TIERS)

function rank(tier: Tier): number {
  return TIER_ORDER.indexOf(tier)
}

function emptyCounts(): TierCounts {
  return { attestedFresh: 0, attestedStale: 0, asserted: 0, userEnrollment: 0, proofLess: 0 }
}

function keyTier(row: KeySessionRow, now: Date, maxAgeHours: number): Tier {
  if (row.binding !== "machine_attested" || row.makThumbprint === null) return "asserted"
  return attestationFresh(row.attestedAt, now, maxAgeHours) ? "attestedFresh" : "attestedStale"
}

function registrationTier(row: RegistrationSessionRow): Tier {
  if (row.activationId === null || row.activationStatus !== "active") return "proofLess"
  return row.userKeyId === null && row.scope === "user" ? "userEnrollment" : "asserted"
}

function weakest(tiers: readonly Tier[]): Tier {
  return tiers.reduce((weak, tier) => (rank(tier) > rank(weak) ? tier : weak))
}

function bestTier(tiers: readonly Tier[]): Tier {
  return tiers.reduce((best, tier) => (rank(tier) < rank(best) ? tier : best))
}

function sessionId(session: DeviceSession): string {
  return `${session.userId}|${session.device}`
}

function collapse(group: readonly DeviceSession[], pick: (tiers: readonly Tier[]) => Tier): DeviceSession[] {
  const [first] = group
  return first ? [{ userId: first.userId, device: first.device, tier: pick(group.map((session) => session.tier)) }] : []
}

function registrationDevice(row: RegistrationSessionRow): string {
  return row.activationId !== null && row.activationStatus === "active" ? `a:${row.activationId}` : `r:${row.id}`
}

export function deviceSessions(input: {
  readonly keys: readonly KeySessionRow[]
  readonly registrations: readonly RegistrationSessionRow[]
  readonly now: Date
  readonly attestationMaxAgeHours: number
}): DeviceSession[] {
  const keyed = input.keys.flatMap((row) =>
    row.userId
      ? [
          {
            userId: row.userId,
            device: `a:${row.activationId}`,
            tier: keyTier(row, input.now, input.attestationMaxAgeHours),
          },
        ]
      : [],
  )
  const fromKeys = [...Map.groupBy(keyed, sessionId).values()].flatMap((group) => collapse(group, weakest))
  const covered = new Set(fromKeys.map(sessionId))
  const fromRegistrations = [
    ...Map.groupBy(
      input.registrations
        .map((row) => ({ userId: row.userId, device: registrationDevice(row), tier: registrationTier(row) }))
        .filter((session) => !covered.has(sessionId(session))),
      sessionId,
    ).values(),
  ].flatMap((group) => collapse(group, bestTier))
  return [...fromKeys, ...fromRegistrations]
}

function tally(tiers: readonly Tier[]): TierCounts {
  return tiers.reduce((counts, tier) => ({ ...counts, [tier]: counts[tier] + 1 }), emptyCounts())
}

function byUser(sessions: readonly DeviceSession[]): Map<string, readonly Tier[]> {
  return new Map(
    [...Map.groupBy(sessions, (session) => session.userId).entries()].map(([userId, group]) => [
      userId,
      group.map((session) => session.tier),
    ]),
  )
}

export function summariseSessions(sessions: readonly DeviceSession[]): SessionSummary {
  const users = [...byUser(sessions).values()]
  return {
    counts: tally(users.map(bestTier)),
    refusedUsers: users.filter((tiers) => tiers.some((tier) => REFUSED.has(tier))).length,
    deviceSessions: tally(sessions.map((session) => session.tier)),
  }
}

function inTier(counts: TierCounts, tier: EnrollmentAdoption.UserTier): boolean {
  if (tier === "refused") return EnrollmentUserKeyAdmin.REFUSED_TIERS.some((refused) => counts[refused] > 0)
  return counts[tier] > 0
}

export function usersInTier(sessions: readonly DeviceSession[], tier: EnrollmentAdoption.UserTier): UserTierRow[] {
  return [...byUser(sessions).entries()]
    .map(([userId, tiers]) => ({ userId, deviceSessions: tally(tiers) }))
    .filter((row) => inTier(row.deviceSessions, tier))
    .sort((left, right) => (left.userId < right.userId ? -1 : left.userId > right.userId ? 1 : 0))
}
