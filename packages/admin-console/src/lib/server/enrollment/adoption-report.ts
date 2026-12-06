import { and, eq, gt, isNull, ne, or, sql } from "drizzle-orm"
import { EnrollmentAdoption } from "@vindcom/platform-core/schemas/enrollment-adoption"
import { EnrollmentToken } from "@vindcom/platform-core/schemas/enrollment-token"
import { EnrollmentUserKeyAdmin } from "@vindcom/platform-core/schemas/enrollment-user-key-admin"
import { db } from "#db"
import { invalidCursor } from "#lib/server/paginate.ts"
import { agentRegistrationTable, enrollmentActivationTable, enrollmentUserKeyTable } from "#schema"
import { INTEGRATION_AGENT_TYPE } from "#lib/server/integration-service-user.ts"
import { listActivationPage } from "./activation-read"
import { attestationStateSql } from "./adoption-state"
import { usersInTier } from "./device-sessions"
import { notBotReplica } from "./fleet-scope"
import { decodeUserCursor, encodeUserCursor } from "./page-cursor"
import { loadDeviceSessions, usersById } from "./user-key-admin"
import { loadUserKeyPolicy } from "./user-key-policy"

const DAY_MS = 86_400_000
const HOUR_MS = 3_600_000

type StateRow = { readonly state: string; readonly count: number }
type KeyRow = {
  readonly binding: EnrollmentUserKeyAdmin.Binding
  readonly platform: string | null
  readonly count: number
  readonly admitted: number
}
type VersionRow = { readonly agentVersion: string | null; readonly count: number }

function round(value: number, places: number): number {
  const factor = 10 ** places
  return Math.round(value * factor) / factor
}

export function shareOf(count: number, total: number): EnrollmentAdoption.Share {
  if (total <= 0) return { count, share: 0, percent: 0 }
  return { count, share: round(count / total, 4), percent: round((count * 100) / total, 1) }
}

function sum(values: readonly number[]): number {
  return values.reduce((total, value) => total + value, 0)
}

export function deviceStatesReport(rows: readonly StateRow[]): EnrollmentAdoption.Report["devices"] {
  const known = rows.flatMap((row) => {
    const state = EnrollmentToken.AttestationState.safeParse(row.state)
    return state.success ? [{ state: state.data, count: Number(row.count) }] : []
  })
  const total = sum(known.map((row) => row.count))
  const countOf = (state: EnrollmentToken.AttestationState) =>
    sum(known.filter((row) => row.state === state).map((row) => row.count))
  const share = (state: EnrollmentToken.AttestationState) => shareOf(countOf(state), total)
  return {
    total,
    states: {
      attestedTpm: share("attested_tpm"),
      attestedSoftware: share("attested_software"),
      attestable: share("attestable"),
      nonWindows: share("non_windows"),
      userEnrolled: share("user_enrolled"),
    },
  }
}

function keyPlatform(value: string | null): EnrollmentAdoption.KeyPlatform {
  const parsed = EnrollmentAdoption.KeyPlatform.safeParse(value?.toLowerCase())
  return parsed.success ? parsed.data : "unknown"
}

export function userKeysReport(rows: readonly KeyRow[]): EnrollmentAdoption.Report["userKeys"] {
  const normalised = rows.map((row) => ({
    binding: row.binding,
    platform: keyPlatform(row.platform),
    count: Number(row.count),
    admitted: Number(row.admitted),
  }))
  const total = sum(normalised.map((row) => row.count))
  const groups = EnrollmentUserKeyAdmin.BINDINGS.flatMap((binding) =>
    EnrollmentAdoption.KEY_PLATFORMS.flatMap((platform) => {
      const matching = normalised.filter((row) => row.binding === binding && row.platform === platform)
      const count = sum(matching.map((row) => row.count))
      if (count === 0) return []
      return [{ binding, platform, admitted: sum(matching.map((row) => row.admitted)), ...shareOf(count, total) }]
    }),
  )
  return { total, admitted: shareOf(sum(normalised.map((row) => row.admitted)), total), byBindingPlatform: groups }
}

export function proofLessReport(rows: readonly VersionRow[]): EnrollmentAdoption.Report["proofLess"] {
  const versions = rows
    .map((row) => ({ agentVersion: (row.agentVersion ?? "unknown").slice(0, 64), count: Number(row.count) }))
    .filter((row) => row.count > 0)
    .sort((left, right) => right.count - left.count || left.agentVersion.localeCompare(right.agentVersion))
  const total = sum(versions.map((row) => row.count))
  const listed = versions.slice(0, EnrollmentAdoption.MAX_AGENT_VERSIONS)
  const rest = sum(versions.slice(EnrollmentAdoption.MAX_AGENT_VERSIONS).map((row) => row.count))
  return {
    total,
    byAgentVersion: listed.map((row) => ({ agentVersion: row.agentVersion, ...shareOf(row.count, total) })),
    otherVersions: shareOf(rest, total),
  }
}

async function activationStates(tenantId: string): Promise<StateRow[]> {
  const a = enrollmentActivationTable
  const state = attestationStateSql()
  return db()
    .select({ state, count: sql<number>`count(*)::int` })
    .from(a)
    .where(and(eq(a.tenantId, tenantId), eq(a.status, "active"), notBotReplica()))
    .groupBy(state)
}

async function userKeyGroups(tenantId: string, freshAfter: Date): Promise<KeyRow[]> {
  const t = enrollmentUserKeyTable
  const a = enrollmentActivationTable
  const admitted = sql<number>`count(*) FILTER (WHERE ${t.binding} = 'machine_attested'
    AND ${a.makThumbprint} IS NOT NULL AND ${t.attestedAt} > ${freshAfter.toISOString()}::timestamptz)::int`
  return db()
    .select({ binding: t.binding, platform: t.platform, count: sql<number>`count(*)::int`, admitted })
    .from(t)
    .innerJoin(a, and(eq(a.id, t.activationId), eq(a.tenantId, t.tenantId)))
    .where(and(eq(t.tenantId, tenantId), eq(t.status, "active"), eq(a.status, "active"), notBotReplica()))
    .groupBy(t.binding, t.platform)
}

async function proofLessVersions(tenantId: string, since: Date): Promise<VersionRow[]> {
  const r = agentRegistrationTable
  const a = enrollmentActivationTable
  return db()
    .select({ agentVersion: r.agentVersion, count: sql<number>`count(*)::int` })
    .from(r)
    .leftJoin(a, and(eq(a.id, r.enrollmentActivationId), eq(a.tenantId, r.tenantId)))
    .where(
      and(
        eq(r.tenantId, tenantId),
        isNull(r.revokedAt),
        gt(r.lastHeartbeatAt, since),
        ne(r.agentType, INTEGRATION_AGENT_TYPE),
        or(isNull(a.id), ne(a.status, "active")),
        notBotReplica(),
      ),
    )
    .groupBy(r.agentVersion)
}

export async function adoptionReport(tenantId: string, now: Date): Promise<EnrollmentAdoption.Report> {
  const windowDays = EnrollmentUserKeyAdmin.READINESS_WINDOW_DAYS
  const policy = await loadUserKeyPolicy(tenantId)
  const freshAfter = new Date(now.getTime() - policy.attestationMaxAgeHours * HOUR_MS)
  const [states, keys, versions] = await Promise.all([
    activationStates(tenantId),
    userKeyGroups(tenantId, freshAfter),
    proofLessVersions(tenantId, new Date(now.getTime() - windowDays * DAY_MS)),
  ])
  return {
    generatedAt: now.toISOString(),
    windowDays,
    attestationMaxAgeHours: policy.attestationMaxAgeHours,
    devices: deviceStatesReport(states),
    userKeys: userKeysReport(keys),
    proofLess: proofLessReport(versions),
  }
}

export async function adoptionDevicePage(
  tenantId: string,
  query: EnrollmentAdoption.DeviceQuery,
): Promise<EnrollmentAdoption.DevicePage> {
  const page = await listActivationPage(tenantId, {
    status: "active",
    attestation: query.state,
    limit: query.limit,
    ...(query.cursor ? { cursor: query.cursor } : {}),
  })
  return { data: page.items, nextCursor: page.nextCursor }
}

export async function adoptionUserPage(
  tenantId: string,
  query: EnrollmentAdoption.UserQuery,
  now: Date,
): Promise<EnrollmentAdoption.UserPage> {
  const after = query.cursor ? decodeUserCursor(query.cursor, query.tier) : null
  if (query.cursor && !after) throw invalidCursor()
  const { sessions } = await loadDeviceSessions(tenantId, now, EnrollmentUserKeyAdmin.READINESS_WINDOW_DAYS)
  const rows = usersInTier(sessions, query.tier).filter((row) => after === null || row.userId > after)
  const page = rows.slice(0, query.limit)
  const identities = await usersById(
    tenantId,
    page.map((row) => row.userId),
  )
  const last = page.at(-1)
  return {
    data: page.map((row) => ({
      userId: row.userId,
      email: identities.get(row.userId)?.email ?? null,
      displayName: identities.get(row.userId)?.displayName ?? null,
      deviceSessions: row.deviceSessions,
    })),
    nextCursor: rows.length > query.limit && last ? encodeUserCursor(query.tier, last.userId) : null,
  }
}
