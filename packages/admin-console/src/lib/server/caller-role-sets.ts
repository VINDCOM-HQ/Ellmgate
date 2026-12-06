export type CallerRoleSets = readonly (readonly string[])[]

export function unionOfRoleSets(sets: CallerRoleSets): string[] {
  return [...new Set(sets.flat())]
}

export function allowedByEverySet(allowedRoleIds: readonly string[] | null, sets: CallerRoleSets): boolean {
  if (!Array.isArray(allowedRoleIds) || allowedRoleIds.length === 0) return true
  return sets.every((set) => allowedRoleIds.some((roleId) => set.includes(roleId)))
}
