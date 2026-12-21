import { and, eq, inArray } from "drizzle-orm"
import { validationError } from "@vindcom/platform-core/http/api-error"
import { db } from "#db"
import { roleTable } from "#schema"
import { isAdministrativeRole } from "#lib/built-in-roles.ts"
import { IntegrationAccessKey } from "@vindcom/platform-core/schemas/integration-access-key"

export namespace IntegrationKeyRoles {
  export const REQUIRED_MESSAGE = "At least one role is required"
  export const FOREIGN_MESSAGE = "One or more roles are not valid for this organisation"
  export const ADMINISTRATOR_ROLE_MESSAGE =
    "Integration keys can only use end-user roles. Pick roles that carry no console permissions."

  export type RoleRow = { readonly id: string; readonly permissions: unknown }

  export function administrativeRoleIds(rows: readonly RoleRow[]): readonly string[] {
    return rows
      .filter((row) => isAdministrativeRole((row.permissions ?? {}) as Record<string, unknown>))
      .map((row) => row.id)
  }

  export async function assertAssignable(tenantId: string, roleIds: readonly string[]): Promise<void> {
    if (roleIds.length === 0) throw validationError("roleIds", REQUIRED_MESSAGE)
    if (roleIds.length > IntegrationAccessKey.MAX_ROLE_IDS) {
      throw validationError("roleIds", `At most ${IntegrationAccessKey.MAX_ROLE_IDS} roles are allowed`)
    }
    const rows = await db()
      .select({ id: roleTable.id, permissions: roleTable.permissions })
      .from(roleTable)
      .where(and(eq(roleTable.tenantId, tenantId), inArray(roleTable.id, [...roleIds])))
    if (rows.length !== roleIds.length) throw validationError("roleIds", FOREIGN_MESSAGE)
    if (administrativeRoleIds(rows).length > 0) throw validationError("roleIds", ADMINISTRATOR_ROLE_MESSAGE)
  }
}
