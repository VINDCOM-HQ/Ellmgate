import type { AuthContext } from "#lib/server/auth.ts"
import { roleSubjectOf } from "#lib/server/role-subject.ts"
import { resolveMatchedRoleIdsForSubject } from "#lib/server/subject-role-resolution.ts"
import { callerDepartmentIds } from "./caller-departments"
import { findCallerUser } from "./caller-user"
import type { PersonaAvailability } from "./persona-availability"

export async function resolveAudienceCaller(auth: AuthContext): Promise<PersonaAvailability.Caller> {
  const tenantId = auth.tenantId
  const [user, roleIds] = await Promise.all([
    findCallerUser(tenantId, auth.userId, auth.subjectSpace),
    resolveMatchedRoleIdsForSubject({ tenantId, subjectId: roleSubjectOf(auth), groups: auth.roles }),
  ])
  const departmentIds = await callerDepartmentIds(tenantId, user?.id)
  return { tenantId, userId: user?.id ?? null, roleIds, departmentIds }
}
