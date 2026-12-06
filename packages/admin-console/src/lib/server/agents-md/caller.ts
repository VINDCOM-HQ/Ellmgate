import { tenantUserIdForSubject } from "#lib/server/subject-user.ts"
import type { SubjectSpace } from "#lib/server/subject-space.ts"
import { resolveMatchedRoleIdsForSubject } from "#lib/server/subject-role-resolution.ts"
import { resolveEffectiveAgentsMd, type EffectiveAgentsMd } from "./resolve"

export async function findTenantUserIdForSubject(
  tenantId: string,
  subjectId: string,
  subjectSpace: SubjectSpace | undefined,
): Promise<string | null> {
  return tenantUserIdForSubject({ tenantId, userId: subjectId, subjectSpace })
}

export async function resolveAgentsMdForCaller(input: {
  readonly tenantId: string
  readonly userId: string | null
  readonly matchedRoleIds: readonly string[]
}): Promise<EffectiveAgentsMd | null> {
  return resolveEffectiveAgentsMd({
    tenantId: input.tenantId,
    userId: input.userId,
    matchedRoleIds: input.matchedRoleIds,
  })
}

export async function resolveAgentsMdForCallerGroups(input: {
  readonly tenantId: string
  readonly subjectId: string
  readonly subjectSpace: SubjectSpace | undefined
  readonly groups: readonly string[]
}): Promise<EffectiveAgentsMd | null> {
  const [matchedRoleIds, userId] = await Promise.all([
    resolveMatchedRoleIdsForSubject({ tenantId: input.tenantId, subjectId: input.subjectId, groups: input.groups }),
    findTenantUserIdForSubject(input.tenantId, input.subjectId, input.subjectSpace),
  ])
  return resolveAgentsMdForCaller({ tenantId: input.tenantId, userId, matchedRoleIds })
}
