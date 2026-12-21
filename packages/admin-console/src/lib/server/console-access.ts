import { eq } from "drizzle-orm"
import { db } from "#db"
import { roleTable } from "#schema"
import { matchRolesForTenantSubject } from "./subject-role-resolution"
import { roleSubjectOf, type RoleSubjectSource } from "./role-subject"
import { isReservedHumanIdentity } from "./service-principal"

export namespace ConsoleAccess {
  export const PERMISSION = "console_access"
  export const REFUSAL_CODE = "console_access_denied"
  export const REFUSAL_MESSAGE = "This account signs in to Ellmgate apps. It has no access to the management console."
  export const REFUSAL_PAGE = "/login/app-account"

  export type Subject = RoleSubjectSource & {
    readonly tenantId: string
    readonly roles: readonly string[]
  }

  export function grants(flags: Readonly<Record<string, unknown>>): boolean {
    return flags[PERMISSION] === true
  }

  export async function allowed(subject: Subject): Promise<boolean> {
    if (isReservedHumanIdentity(roleSubjectOf(subject))) return false
    const roles = await db()
      .select({
        id: roleTable.id,
        idpGroupIds: roleTable.idpGroupIds,
        entraGroupIds: roleTable.entraGroupIds,
        applicability: roleTable.applicability,
        permissions: roleTable.permissions,
      })
      .from(roleTable)
      .where(eq(roleTable.tenantId, subject.tenantId))
    const matched = await matchRolesForTenantSubject({
      tenantId: subject.tenantId,
      subjectId: roleSubjectOf(subject),
      groups: subject.roles,
      roles,
    })
    return matched.some((role) => grants(role.permissions as Record<string, unknown>))
  }

  const verdicts = new WeakMap<object, Promise<boolean>>()

  export function allowedFor(key: object, subject: Subject): Promise<boolean> {
    const cached = verdicts.get(key)
    if (cached) return cached
    const verdict = allowed(subject)
    verdicts.set(key, verdict)
    return verdict
  }
}
