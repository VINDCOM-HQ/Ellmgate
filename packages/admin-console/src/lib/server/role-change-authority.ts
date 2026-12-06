import type { AuthContext } from "./auth"
import { ApiError } from "./api-utils"
import { auditLog } from "./audit"
import { getMergedPermissionFlags } from "./department-auth"
import { RoleActions } from "#lib/role-actions.ts"

export namespace RoleChangeAuthority {
  export const ADMIN_ROLE_CODE = "admin_role_change_forbidden"
  export const ADMIN_ROLE_MESSAGE = RoleActions.ADMIN_ROLE_MESSAGE
  export const READ_ONLY_CODE = "system_role_read_only"
  export const READ_ONLY_MESSAGE =
    "Built-in roles keep their name and permissions. You can still change who holds them."

  export const BUILT_IN_MEMBERSHIP_CODE = "built_in_role_membership_forbidden"
  export const BUILT_IN_MEMBERSHIP_MESSAGE = RoleActions.BUILT_IN_MEMBERSHIP_MESSAGE

  export type Permissions = Readonly<Record<string, unknown>> | null | undefined

  export type Change = {
    readonly before: Permissions
    readonly after: Permissions
    readonly system: boolean
    readonly renamed: boolean
    readonly permissionsChanged: boolean
    readonly membershipChanged: boolean
  }

  export type Refusal = { readonly code: string; readonly message: string }

  export function refusal(actorFlags: Readonly<Record<string, boolean>>, change: Change): Refusal | null {
    if (change.system && (change.renamed || change.permissionsChanged)) {
      return { code: READ_ONLY_CODE, message: READ_ONLY_MESSAGE }
    }
    const administrative = [change.before, change.after].some(RoleActions.carriesAdministrativeAuthority)
    if (administrative && actorFlags.manage_admin_roles !== true) {
      return { code: ADMIN_ROLE_CODE, message: ADMIN_ROLE_MESSAGE }
    }
    if (change.system && change.membershipChanged && actorFlags.manage_admin_roles !== true) {
      return { code: BUILT_IN_MEMBERSHIP_CODE, message: BUILT_IN_MEMBERSHIP_MESSAGE }
    }
    return null
  }

  export function sameFlags(left: Permissions, right: Permissions): boolean {
    const keys = new Set([...Object.keys(left ?? {}), ...Object.keys(right ?? {})])
    return [...keys].every((key) => ((left ?? {})[key] === true) === ((right ?? {})[key] === true))
  }

  export async function enforce(
    auth: AuthContext,
    request: Request,
    change: Change,
    resourceId: string | undefined,
  ): Promise<void> {
    const decision = refusal(await getMergedPermissionFlags(auth), change)
    if (!decision) return
    await auditLog(auth, request, 403, {
      resource: "role",
      ...(resourceId ? { resourceId } : {}),
      action: "role.change_refused",
      details: { reason: decision.code },
    })
    throw new ApiError(403, decision.message, decision.code)
  }
}
