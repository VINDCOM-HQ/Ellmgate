import { z } from "zod"
import { and, eq, inArray } from "drizzle-orm"
import { db } from "#db"
import { roleTable, userTable } from "#schema"
import { validationError } from "@vindcom/platform-core/http/api-error"

export const POLICY_USER_TARGET_LIMIT = 200

export const PolicyRoleTargets = z.array(z.string().uuid())

export const PolicyUserTargets = z
  .array(z.string().uuid())
  .max(POLICY_USER_TARGET_LIMIT)
  .transform((ids) => [...new Set(ids)])

export type PolicyTargetInput = {
  readonly roleIds?: readonly string[]
  readonly userIds?: readonly string[]
}

async function countTenantRoles(tenantId: string, roleIds: readonly string[]): Promise<number> {
  const rows = await db()
    .select({ id: roleTable.id })
    .from(roleTable)
    .where(and(eq(roleTable.tenantId, tenantId), inArray(roleTable.id, [...roleIds])))
  return new Set(rows.map((row) => row.id)).size
}

async function countTenantUsers(tenantId: string, userIds: readonly string[]): Promise<number> {
  const rows = await db()
    .select({ id: userTable.id })
    .from(userTable)
    .where(and(eq(userTable.tenantId, tenantId), inArray(userTable.id, [...userIds])))
  return new Set(rows.map((row) => row.id)).size
}

export async function assertPolicyTargetsInTenant(tenantId: string, targets: PolicyTargetInput): Promise<void> {
  const roleIds = [...new Set(targets.roleIds ?? [])]
  const userIds = [...new Set(targets.userIds ?? [])]
  if (roleIds.length > 0 && (await countTenantRoles(tenantId, roleIds)) !== roleIds.length) {
    throw validationError("roleIds", "One or more roles are not valid for this organisation")
  }
  if (userIds.length > 0 && (await countTenantUsers(tenantId, userIds)) !== userIds.length) {
    throw validationError("userIds", "One or more users are not valid for this organisation")
  }
}

export function policyTargetAuditDetails(targets: PolicyTargetInput): Record<string, number> {
  return {
    ...(targets.roleIds === undefined ? {} : { targetRoleCount: targets.roleIds.length }),
    ...(targets.userIds === undefined ? {} : { targetUserCount: targets.userIds.length }),
  }
}
