import { and, eq, gt, inArray, isNull, ne, sql } from "drizzle-orm"
import { ConsoleChangeFields } from "#lib/server/console-change-fields.ts"
import type { EnrollmentUserKeyAdmin } from "@vindcom/platform-core/schemas/enrollment-user-key-admin"
import { db, withTenantDbTransaction } from "#db"
import {
  agentRegistrationTable,
  auditTrailTable,
  enrollmentActivationTable,
  enrollmentUserKeyTable,
  tenantTable,
  userTable,
} from "#schema"
import { INTEGRATION_AGENT_TYPE } from "#lib/server/integration-service-user.ts"
import { devicePolicyReports } from "./device-policy-report-cache"
import { deviceSessions, summariseSessions, type DeviceSession } from "./device-sessions"
import { notBotReplica } from "./fleet-scope"
import { adminActor, auditRow } from "./user-key-audit"
import { invalidateUserKeyPolicy, loadUserKeyPolicy, type UserKeyPolicy } from "./user-key-policy"
import type { AdminActorRef } from "./user-key-revocation"
import { signAuditRow, signAuditRows } from "#lib/server/audit-signing.ts"

const DAY_MS = 86_400_000

export async function activationInTenant(tenantId: string, activationId: string): Promise<boolean> {
  const a = enrollmentActivationTable
  const [row] = await db()
    .select({ id: a.id })
    .from(a)
    .where(and(eq(a.tenantId, tenantId), eq(a.id, activationId)))
    .limit(1)
  return row !== undefined
}

export async function userInTenant(tenantId: string, userId: string): Promise<boolean> {
  const [row] = await db()
    .select({ id: userTable.id })
    .from(userTable)
    .where(and(eq(userTable.tenantId, tenantId), eq(userTable.id, userId)))
    .limit(1)
  return row !== undefined
}

export async function setActivationUserKeyCap(input: {
  readonly tenantId: string
  readonly activationId: string
  readonly cap: number | null
  readonly actor: AdminActorRef
}): Promise<{ readonly previous: number | null; readonly cap: number | null } | null> {
  return withTenantDbTransaction(input.tenantId, async (tx) => {
    const a = enrollmentActivationTable
    const [current] = await tx
      .select({ cap: a.userKeyCap })
      .from(a)
      .where(and(eq(a.tenantId, input.tenantId), eq(a.id, input.activationId)))
      .for("update")
      .limit(1)
    if (!current) return null
    await tx
      .update(a)
      .set({ userKeyCap: input.cap })
      .where(and(eq(a.tenantId, input.tenantId), eq(a.id, input.activationId)))
    await tx.insert(auditTrailTable).values(
      await signAuditRow(
        auditRow({
          tenantId: input.tenantId,
          actor: adminActor(input.actor),
          action: "enrollment_user_key_cap_change",
          resource: "enrollment_activation",
          resourceId: input.activationId,
          details: {
            change: ConsoleChangeFields.changeDetail("enrollment_activation", {
              before: { userKeyCap: current.cap },
              after: { userKeyCap: input.cap },
            }),
          },
        }),
      ),
    )
    return { previous: current.cap, cap: input.cap }
  })
}

export async function updateUserKeySettings(input: {
  readonly tenantId: string
  readonly changes: Partial<{
    requireEnrolledDeviceMode: EnrollmentUserKeyAdmin.EnrolledDeviceMode
    userKeyCapDefault: number
    userKeyDormantDays: number
    attestationMaxAgeHours: number
  }>
  readonly actor: AdminActorRef
  readonly authorise: (before: UserKeyPolicy) => Promise<void>
}): Promise<void> {
  await withTenantDbTransaction(input.tenantId, async (tx) => {
    const [before] = await tx
      .select({
        requireEnrolledDeviceMode: tenantTable.requireEnrolledDeviceMode,
        userKeyCapDefault: tenantTable.userKeyCapDefault,
        userKeyDormantDays: tenantTable.userKeyDormantDays,
        attestationMaxAgeHours: tenantTable.attestationMaxAgeHours,
      })
      .from(tenantTable)
      .where(eq(tenantTable.id, input.tenantId))
      .for("no key update")
      .limit(1)
    if (!before) return
    await input.authorise(before)
    const mode = input.changes.requireEnrolledDeviceMode
    await tx.update(tenantTable).set(input.changes).where(eq(tenantTable.id, input.tenantId))
    const actor = adminActor(input.actor)
    const requirementChanged = mode !== undefined && mode !== before.requireEnrolledDeviceMode
    const rows = [
      auditRow({
        tenantId: input.tenantId,
        actor,
        action: "enrollment_user_key_settings_change",
        resource: "tenant",
        resourceId: input.tenantId,
        details: { change: ConsoleChangeFields.changeDetail("tenant", { before, after: { ...before, ...input.changes } }) },
      }),
      ...(requirementChanged
        ? [
            auditRow({
              tenantId: input.tenantId,
              actor,
              action: "tenant_require_enrolled_device_change",
              resource: "tenant",
              resourceId: input.tenantId,
              details: { change: ConsoleChangeFields.changeDetail("tenant", { fields: ["requireEnrolledDeviceMode"] }) },
            }),
          ]
        : []),
    ]
    await tx.insert(auditTrailTable).values(await signAuditRows(rows))
  })
  invalidateUserKeyPolicy(input.tenantId)
  devicePolicyReports.forget(input.tenantId)
}

export type LoadedSessions = {
  readonly sessions: readonly DeviceSession[]
  readonly attestationMaxAgeHours: number
}

export async function loadDeviceSessions(tenantId: string, now: Date, windowDays: number): Promise<LoadedSessions> {
  const since = new Date(now.getTime() - windowDays * DAY_MS)
  const policy = await loadUserKeyPolicy(tenantId)
  const t = enrollmentUserKeyTable
  const a = enrollmentActivationTable
  const r = agentRegistrationTable
  const keys = await db()
    .select({
      userId: t.userId,
      activationId: t.activationId,
      binding: t.binding,
      attestedAt: t.attestedAt,
      makThumbprint: a.makThumbprint,
    })
    .from(t)
    .innerJoin(a, and(eq(a.id, t.activationId), eq(a.tenantId, t.tenantId)))
    .where(
      and(
        eq(t.tenantId, tenantId),
        eq(t.status, "active"),
        eq(a.status, "active"),
        notBotReplica(),
        gt(t.lastSeenAt, since),
      ),
    )
  const registrations = await db()
    .select({
      id: r.id,
      userId: r.userId,
      activationId: a.id,
      activationStatus: a.status,
      userKeyId: r.enrollmentUserKeyId,
      scope: a.scope,
    })
    .from(r)
    .leftJoin(a, and(eq(a.id, r.enrollmentActivationId), eq(a.tenantId, r.tenantId)))
    .where(
      and(
        eq(r.tenantId, tenantId),
        isNull(r.revokedAt),
        gt(r.lastHeartbeatAt, since),
        ne(r.agentType, INTEGRATION_AGENT_TYPE),
        notBotReplica(),
      ),
    )
  return {
    sessions: deviceSessions({ keys, registrations, now, attestationMaxAgeHours: policy.attestationMaxAgeHours }),
    attestationMaxAgeHours: policy.attestationMaxAgeHours,
  }
}

export async function enrolledDeviceReadiness(
  tenantId: string,
  now: Date,
  windowDays: number,
): Promise<Omit<EnrollmentUserKeyAdmin.Readiness, "gateway" | "wouldRefuse">> {
  const { sessions } = await loadDeviceSessions(tenantId, now, windowDays)
  return { windowDays, ...summariseSessions(sessions) }
}

export type UserIdentity = { readonly email: string | null; readonly displayName: string | null }

export async function usersById(tenantId: string, ids: readonly string[]): Promise<ReadonlyMap<string, UserIdentity>> {
  if (ids.length === 0) return new Map()
  const rows = await db()
    .select({ id: userTable.id, email: userTable.email, displayName: userTable.displayName })
    .from(userTable)
    .where(and(eq(userTable.tenantId, tenantId), inArray(userTable.id, [...ids])))
  return new Map(rows.map((row) => [row.id, { email: row.email ?? null, displayName: row.displayName ?? null }]))
}

export async function userKeyCountsByActivation(
  tenantId: string,
  activationIds: readonly string[],
): Promise<ReadonlyMap<string, number>> {
  if (activationIds.length === 0) return new Map()
  const t = enrollmentUserKeyTable
  const rows = await db()
    .select({ activationId: t.activationId, value: sql<number>`count(*)::int` })
    .from(t)
    .where(and(eq(t.tenantId, tenantId), eq(t.status, "active"), inArray(t.activationId, [...activationIds])))
    .groupBy(t.activationId)
  return new Map(rows.map((row) => [row.activationId, Number(row.value)]))
}
