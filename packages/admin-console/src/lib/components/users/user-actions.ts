import { isServiceAccount, matchedRoles, type Role, type User } from "./user-directory.ts"

export namespace UserActions {
  export type Lock = "manage_users_required" | "global_administrator_required"

  export type Viewer = {
    readonly flags: Readonly<Record<string, boolean>>
    readonly isOwner: boolean
    readonly email: string
    readonly isCommunityMode: boolean
  }

  const MESSAGES: Readonly<Record<Lock, string>> = {
    manage_users_required: "Read only. Changing users needs the Manage users permission.",
    global_administrator_required:
      "Only a Global Administrator can change someone who can sign in to the management console.",
  }

  const LABELS: Readonly<Record<Lock, string>> = {
    manage_users_required: "Read only",
    global_administrator_required: "Global Administrator only",
  }

  export function lockMessage(lock: Lock): string {
    return MESSAGES[lock]
  }

  export function lockLabel(lock: Lock): string {
    return LABELS[lock]
  }

  export function canManageUsers(viewer: Viewer): boolean {
    return viewer.flags.manage_users === true
  }

  export function holdsConsoleAccess(user: User, roles: readonly Role[]): boolean {
    return matchedRoles(user, roles).some((role) => role.permissions?.console_access === true)
  }

  export function lock(viewer: Viewer, user: User, roles: readonly Role[]): Lock | null {
    if (!canManageUsers(viewer)) return "manage_users_required"
    if (viewer.flags.manage_admin_roles !== true && holdsConsoleAccess(user, roles)) {
      return "global_administrator_required"
    }
    return null
  }

  export function canAddUsers(viewer: Viewer): boolean {
    return viewer.isCommunityMode && canManageUsers(viewer)
  }

  function isResettableAccount(viewer: Viewer, user: User): boolean {
    return (
      viewer.isCommunityMode &&
      user.enabled &&
      user.authSource === "local" &&
      user.isOwner !== true &&
      !isServiceAccount(user) &&
      user.email.toLowerCase() !== viewer.email.toLowerCase()
    )
  }

  export function canResetPassword(viewer: Viewer, user: User, roles: readonly Role[]): boolean {
    if (!canManageUsers(viewer) || !isResettableAccount(viewer, user)) return false
    return viewer.isOwner || !holdsConsoleAccess(user, roles)
  }
}
