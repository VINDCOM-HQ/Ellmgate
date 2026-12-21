import { and, desc, eq, isNotNull } from "drizzle-orm"
import { nowMs } from "@vindcom/admin-console-core/clock"
import { ElevatedExecution } from "@vindcom/platform-core/schemas/elevated-execution"
import { db } from "#db"
import { agentRegistrationTable, userTable } from "#schema"
import { ApiError } from "#lib/server/api-utils.ts"
import { resolveMatchedRoleIdsForSubject } from "#lib/server/subject-role-resolution.ts"
import { callerDevice } from "./device"
import { loadEntries } from "./entries"
import { ReservedGroups } from "@vindcom/platform-core/security/reserved-groups"

export const EFFECTIVE_WARNINGS = [
  "device_not_active",
  "clone_suspected",
  "hostname_not_unique",
  "no_reported_hostname",
  "no_group_snapshot",
  "decided_by_default",
] as const
export type EffectiveWarning = (typeof EFFECTIVE_WARNINGS)[number]

export type EffectiveResult = {
  readonly mode: ElevatedExecution.Mode
  readonly decidedBy: string | null
  readonly warnings: readonly EffectiveWarning[]
}

type Person = { readonly id: string; readonly roleIds: readonly string[]; readonly hasSnapshot: boolean }

async function personOf(tenantId: string, userId: string): Promise<Person> {
  const [user] = await db()
    .select({
      id: userTable.id,
      idpUserId: userTable.idpUserId,
      idpGroupsSnapshot: userTable.idpGroupsSnapshot,
      isOwner: userTable.isOwner,
    })
    .from(userTable)
    .where(and(eq(userTable.tenantId, tenantId), eq(userTable.id, userId)))
    .limit(1)
  if (!user) throw new ApiError(404, "Person not found")
  const groups = ReservedGroups.forSubject({ isOwner: user.isOwner, externalGroups: user.idpGroupsSnapshot })
  const roleIds = await resolveMatchedRoleIdsForSubject({
    tenantId,
    subjectId: user.idpUserId.trim() || user.id,
    groups,
  })
  return { id: user.id, roleIds, hasSnapshot: user.idpGroupsSnapshot !== null }
}

async function latestReportedHostname(tenantId: string, activationId: string): Promise<string | null> {
  const [row] = await db()
    .select({ hostname: agentRegistrationTable.hostname })
    .from(agentRegistrationTable)
    .where(
      and(
        eq(agentRegistrationTable.tenantId, tenantId),
        eq(agentRegistrationTable.enrollmentActivationId, activationId),
        isNotNull(agentRegistrationTable.lastHeartbeatAt),
      ),
    )
    .orderBy(desc(agentRegistrationTable.lastHeartbeatAt))
    .limit(1)
  return row?.hostname ?? null
}

function warningsFor(
  device: ElevatedExecution.CallerDevice,
  person: Person,
  decidedBy: string | null,
): EffectiveWarning[] {
  const flags: ReadonlyArray<readonly [EffectiveWarning, boolean]> = [
    ["device_not_active", !device.active],
    ["clone_suspected", device.cloneSuspected],
    ["hostname_not_unique", device.hostname !== null && !device.hostnameUnique],
    ["no_reported_hostname", device.reportedHostname === null],
    ["no_group_snapshot", !person.hasSnapshot],
    ["decided_by_default", decidedBy === null],
  ]
  return flags.filter(([, raised]) => raised).map(([warning]) => warning)
}

export async function effectiveFor(
  tenantId: string,
  userId: string,
  activationId: string,
  now: Date = new Date(nowMs()),
): Promise<EffectiveResult> {
  const [person, entries, reported] = await Promise.all([
    personOf(tenantId, userId),
    loadEntries(tenantId),
    latestReportedHostname(tenantId, activationId),
  ])
  const device = await callerDevice(tenantId, activationId, reported, now)
  if (device === null) throw new ApiError(404, "Device not found")
  const resolution = ElevatedExecution.resolve(entries, { userId: person.id, roleIds: person.roleIds, device }, now)
  return {
    mode: resolution.mode,
    decidedBy: resolution.decidedBy,
    warnings: warningsFor(device, person, resolution.decidedBy),
  }
}
