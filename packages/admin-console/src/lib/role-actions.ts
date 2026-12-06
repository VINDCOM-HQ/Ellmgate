import { holdsAny, ROLE_WRITE_PERMISSIONS } from "./access-permissions"
import { isAdministrativeRole } from "./built-in-roles"
import { carriesDepartmentScope } from "./department-scope"
import { effectiveConsoleFlags } from "./role-permission-catalogue"

export namespace RoleActions {
  export type Flags = Readonly<Record<string, boolean>>

  export type Permissions = Readonly<Record<string, unknown>> | null | undefined

  export type Role = { readonly isSystem: boolean; readonly permissions?: Permissions }

  export type SheetAccess = {
    readonly canSave: boolean
    readonly membership: boolean
    readonly permissions: boolean
    readonly notice: string | null
  }

  export const READ_ONLY_MESSAGE =
    "Read only. Changing roles needs the Manage administrator roles or Assign end-user roles permission."
  export const ADMIN_ROLE_MESSAGE =
    "Only a Global Administrator can create, change, assign or remove roles that carry console permissions."
  export const BUILT_IN_MEMBERSHIP_MESSAGE = "Only a Global Administrator can change who a built-in role applies to."
  export const CONSOLE_PERMISSIONS_MESSAGE = "Only a Global Administrator can grant console permissions."

  function carriesAdvisorPolicy(permissions: Permissions): boolean {
    const value = (permissions ?? {}).advisorPolicy
    return value !== undefined && value !== null
  }

  export function carriesAdministrativeAuthority(permissions: Permissions): boolean {
    return isAdministrativeRole(permissions) || carriesDepartmentScope(permissions) || carriesAdvisorPolicy(permissions)
  }

  function effective(flags: Flags): Flags {
    return effectiveConsoleFlags(flags)
  }

  export function canCreate(flags: Flags): boolean {
    return holdsAny(effective(flags), ROLE_WRITE_PERMISSIONS)
  }

  export function managesAdministratorRoles(flags: Flags): boolean {
    return effective(flags).manage_admin_roles === true
  }

  export function sheetAccess(flags: Flags, role: Role | null): SheetAccess {
    if (!canCreate(flags)) return { canSave: false, membership: false, permissions: false, notice: READ_ONLY_MESSAGE }
    const builtIn = role?.isSystem === true
    if (managesAdministratorRoles(flags)) {
      return { canSave: true, membership: true, permissions: !builtIn, notice: null }
    }
    if (carriesAdministrativeAuthority(role?.permissions)) {
      return { canSave: false, membership: false, permissions: false, notice: ADMIN_ROLE_MESSAGE }
    }
    if (builtIn) return { canSave: true, membership: false, permissions: false, notice: BUILT_IN_MEMBERSHIP_MESSAGE }
    return { canSave: true, membership: true, permissions: false, notice: CONSOLE_PERMISSIONS_MESSAGE }
  }

  export function canDelete(flags: Flags, role: Role): boolean {
    return !role.isSystem && sheetAccess(flags, role).canSave
  }
}
