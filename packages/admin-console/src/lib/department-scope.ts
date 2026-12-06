export const DEPARTMENT_SCOPE_KEY = "department_scope_id"

export const DEPARTMENT_SCOPED_FLAGS = ["view_department_usage", "export_chargeback"] as const

type Permissions = Readonly<Record<string, unknown>> | null | undefined

export type MergedDepartmentScope = {
  readonly departmentScopeId: string | null
  readonly departmentScopeConflict: boolean
}

export function roleUsesDepartmentScope(flags: Permissions): boolean {
  return DEPARTMENT_SCOPED_FLAGS.some((flag) => (flags ?? {})[flag] === true)
}

export function storedScopeOf(permissions: Permissions): string | null {
  const value = (permissions ?? {})[DEPARTMENT_SCOPE_KEY]
  return typeof value === "string" && value.length > 0 ? value : null
}

export function carriesDepartmentScope(permissions: Permissions): boolean {
  return storedScopeOf(permissions) !== null
}

export function mergedDepartmentScope(roles: readonly { readonly permissions: unknown }[]): MergedDepartmentScope {
  const scopes = new Set(
    roles
      .map((role) => (role.permissions ?? {}) as Record<string, unknown>)
      .filter(roleUsesDepartmentScope)
      .map(storedScopeOf)
      .filter((scope): scope is string => scope !== null),
  )
  if (scopes.size > 1) return { departmentScopeId: null, departmentScopeConflict: true }
  return { departmentScopeId: [...scopes][0] ?? null, departmentScopeConflict: false }
}
