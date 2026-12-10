export type PolicyCaller = {
  readonly roleIds: readonly string[]
  readonly userId: string | null
}

export type PolicyScope = "global" | "role" | "user"

export type PolicyTargets = {
  readonly roleIds: readonly string[] | null
  readonly userIds?: readonly string[] | null
}

export const SCOPE_RANK: Readonly<Record<PolicyScope, number>> = { global: 0, role: 1, user: 2 }

function targetsOf(policy: PolicyTargets): { roleIds: readonly string[]; userIds: readonly string[] } {
  return { roleIds: policy.roleIds ?? [], userIds: policy.userIds ?? [] }
}

export function isGlobalPolicy(policy: PolicyTargets): boolean {
  const targets = targetsOf(policy)
  return targets.roleIds.length === 0 && targets.userIds.length === 0
}

export function policyScopeFor(policy: PolicyTargets, caller: PolicyCaller): PolicyScope | null {
  const targets = targetsOf(policy)
  if (targets.roleIds.length === 0 && targets.userIds.length === 0) return "global"
  if (caller.userId !== null && targets.userIds.includes(caller.userId)) return "user"
  if (targets.roleIds.some((id) => caller.roleIds.includes(id))) return "role"
  return null
}
