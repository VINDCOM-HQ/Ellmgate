import { and, eq } from "drizzle-orm"
import { db } from "#db"
import { userTable } from "#schema"
import type { AuthContext } from "./auth"
import { ApiError } from "./api-utils"
import { auditLog } from "./audit"
import { getMergedPermissionFlags } from "./department-auth"
import { PermissionGate } from "./permission-gate"
import { loadTenantRolesForSubject } from "./subject-role-resolution"
import { ReservedGroups } from "@vindcom/platform-core/security/reserved-groups"

export namespace AdminTargetAuthority {
  export const CODE = "admin_user_change_forbidden"
  export const MESSAGE =
    "Only a Global Administrator can suspend, restore, disable, enable or delete someone who can sign in to the management console."

  export type Action = "suspend" | "restore" | "disable" | "enable" | "delete"

  type Target = {
    readonly id: string
    readonly idpUserId: string
    readonly isOwner: boolean
    readonly idpGroupsSnapshot: string[] | null
  }

  export function refused(actorFlags: Readonly<Record<string, boolean>>, targetHoldsConsoleAccess: boolean): boolean {
    return targetHoldsConsoleAccess && actorFlags.manage_admin_roles !== true
  }

  async function loadTarget(tenantId: string, userId: string): Promise<Target | undefined> {
    const [target] = await db()
      .select({
        id: userTable.id,
        idpUserId: userTable.idpUserId,
        isOwner: userTable.isOwner,
        idpGroupsSnapshot: userTable.idpGroupsSnapshot,
      })
      .from(userTable)
      .where(and(eq(userTable.id, userId), eq(userTable.tenantId, tenantId)))
      .limit(1)
    return target
  }

  async function holdsConsoleAccess(tenantId: string, target: Target): Promise<boolean> {
    const groups = ReservedGroups.forSubject({ isOwner: target.isOwner, externalGroups: target.idpGroupsSnapshot })
    const roles = await loadTenantRolesForSubject({ tenantId, subjectId: target.idpUserId, groups })
    return PermissionGate.mergedFlags(roles).console_access === true
  }

  export async function enforce(auth: AuthContext, request: Request, userId: string, action: Action): Promise<void> {
    const target = await loadTarget(auth.tenantId, userId)
    if (!target) return
    const actorFlags = await getMergedPermissionFlags(auth)
    if (actorFlags.manage_admin_roles === true) return
    if (!refused(actorFlags, await holdsConsoleAccess(auth.tenantId, target))) return
    await auditLog(auth, request, 403, {
      resource: "user",
      resourceId: target.id,
      action: "user.change_refused",
      details: { reason: CODE, attempted: action },
    })
    throw new ApiError(403, MESSAGE, CODE)
  }
}
