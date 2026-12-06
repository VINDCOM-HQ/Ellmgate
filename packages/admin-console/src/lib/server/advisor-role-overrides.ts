import { and, eq, inArray } from "drizzle-orm"
import { db } from "#db"
import { roleTable } from "#schema"
import { AdvisorConfig } from "@vindcom/platform-core/schemas/advisor-config"
import {
  parseActingRoleIdsHeader,
  parseGroupsHeader,
  parsePrincipalHeader,
  resolveEffectiveRoleIds,
} from "./gateway-roles"

const CALLER_HEADERS = ["x-user-subject", "x-user-groups", "x-ellmgate-acting-role-ids"] as const

export function hasCallerScope(headers: Headers): boolean {
  return CALLER_HEADERS.some((name) => (headers.get(name) ?? "").trim().length > 0)
}

export function applyRoleOverrides(base: AdvisorConfig.Managed, rolePermissions: readonly unknown[]): AdvisorConfig.Managed {
  return rolePermissions
    .flatMap((permissions) => {
      const parsed = AdvisorConfig.RoleOverride.safeParse(
        (permissions as Record<string, unknown> | null)?.advisorPolicy,
      )
      return parsed.success ? [parsed.data] : []
    })
    .reduce((merged, override) => AdvisorConfig.mergeWithRoleOverride(merged, override), base)
}

export async function loadCallerRolePermissions(tenantId: string, headers: Headers): Promise<unknown[]> {
  if (!hasCallerScope(headers)) return []
  const roleIds = await resolveEffectiveRoleIds(
    tenantId,
    parseGroupsHeader(headers.get("x-user-groups")),
    parseActingRoleIdsHeader(headers.get("x-ellmgate-acting-role-ids")),
    parsePrincipalHeader(headers.get("x-user-subject")),
  )
  if (roleIds.length === 0) return []
  const rows = await db()
    .select({ permissions: roleTable.permissions })
    .from(roleTable)
    .where(and(eq(roleTable.tenantId, tenantId), inArray(roleTable.id, roleIds)))
  return rows.map((row) => row.permissions)
}
