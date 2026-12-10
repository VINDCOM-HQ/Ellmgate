import { and, asc, eq, inArray, ne, notLike } from "drizzle-orm"
import type { ElevatedExecution } from "@vindcom/platform-core/schemas/elevated-execution"
import { validationError } from "@vindcom/platform-core/http/api-error"
import { db } from "#db"
import { enrollmentActivationTable, enrollmentTokenTable, roleTable, userTable } from "#schema"
import { INTEGRATION_IDP_PREFIX } from "#lib/server/integration-service-user.ts"

export const PICKER_LIMIT = 2000

export type PickerUser = ElevatedExecution.PickerUser
export type PickerRole = ElevatedExecution.PickerRole
export type PickerDevice = ElevatedExecution.PickerDevice
export type PickerGroup = ElevatedExecution.PickerGroup
export type Targets = ElevatedExecution.Targets

type IdTable = typeof userTable | typeof roleTable | typeof enrollmentActivationTable | typeof enrollmentTokenTable

async function knownIds(table: IdTable, tenantId: string, ids: readonly string[]): Promise<ReadonlySet<string>> {
  if (ids.length === 0) return new Set()
  const rows = await db()
    .select({ id: table.id })
    .from(table)
    .where(and(eq(table.tenantId, tenantId), inArray(table.id, [...ids])))
  return new Set(rows.map((row) => row.id))
}

async function assertKnown(table: IdTable, tenantId: string, ids: readonly string[], path: string): Promise<void> {
  const unique = [...new Set(ids.map((id) => id.toLowerCase()))]
  const known = await knownIds(table, tenantId, unique)
  if (unique.some((id) => !known.has(id))) throw validationError(path, "Choose people and devices from this deployment")
}

export async function assertTargetsInTenant(tenantId: string, input: ElevatedExecution.EntryInput): Promise<void> {
  const people = input.people.kind === "selected" ? input.people : { userIds: [], roleIds: [] }
  const devices = input.devices.kind === "selected" ? input.devices : { activationIds: [], tokenIds: [] }
  await Promise.all([
    assertKnown(userTable, tenantId, people.userIds, "people.userIds"),
    assertKnown(roleTable, tenantId, people.roleIds, "people.roleIds"),
    assertKnown(enrollmentActivationTable, tenantId, devices.activationIds, "devices.activationIds"),
    assertKnown(enrollmentTokenTable, tenantId, devices.tokenIds, "devices.tokenIds"),
  ])
}

export function normalisedInput(input: ElevatedExecution.EntryInput): ElevatedExecution.EntryInput {
  const lower = (ids: readonly string[]) => [...new Set(ids.map((id) => id.toLowerCase()))]
  const people: ElevatedExecution.People =
    input.people.kind === "anyone"
      ? input.people
      : { kind: "selected", userIds: lower(input.people.userIds), roleIds: lower(input.people.roleIds) }
  const devices: ElevatedExecution.Devices =
    input.devices.kind === "any"
      ? input.devices
      : {
          kind: "selected",
          activationIds: lower(input.devices.activationIds),
          tokenIds: lower(input.devices.tokenIds),
          hostnames: [...new Set(input.devices.hostnames)],
        }
  return { ...input, people, devices, note: input.note.trim() }
}

export async function loadTargets(tenantId: string): Promise<Targets> {
  const [users, roles, devices, groups] = await Promise.all([
    db()
      .select({ id: userTable.id, displayName: userTable.displayName, email: userTable.email })
      .from(userTable)
      .where(
        and(
          eq(userTable.tenantId, tenantId),
          eq(userTable.enabled, true),
          notLike(userTable.idpUserId, `${INTEGRATION_IDP_PREFIX}%`),
        ),
      )
      .orderBy(asc(userTable.displayName))
      .limit(PICKER_LIMIT),
    db()
      .select({ id: roleTable.id, name: roleTable.name })
      .from(roleTable)
      .where(eq(roleTable.tenantId, tenantId))
      .orderBy(asc(roleTable.name)),
    db()
      .select({
        id: enrollmentActivationTable.id,
        hostname: enrollmentActivationTable.hostname,
        platform: enrollmentActivationTable.platform,
        makProtection: enrollmentActivationTable.makProtection,
        tokenId: enrollmentActivationTable.tokenId,
        scope: enrollmentActivationTable.scope,
        lastHeartbeatAt: enrollmentActivationTable.lastHeartbeatAt,
      })
      .from(enrollmentActivationTable)
      .where(and(eq(enrollmentActivationTable.tenantId, tenantId), eq(enrollmentActivationTable.status, "active")))
      .orderBy(asc(enrollmentActivationTable.hostname))
      .limit(PICKER_LIMIT),
    db()
      .select({ id: enrollmentTokenTable.id, label: enrollmentTokenTable.label, tokenClass: enrollmentTokenTable.tokenClass })
      .from(enrollmentTokenTable)
      .where(and(eq(enrollmentTokenTable.tenantId, tenantId), ne(enrollmentTokenTable.revoked, true)))
      .orderBy(asc(enrollmentTokenTable.label)),
  ])
  return {
    users,
    roles,
    devices: devices.map((device) => ({ ...device, lastHeartbeatAt: device.lastHeartbeatAt?.toISOString() ?? null })),
    groups,
  }
}
