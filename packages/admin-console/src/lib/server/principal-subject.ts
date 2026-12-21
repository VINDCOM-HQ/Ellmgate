import { and, eq } from "drizzle-orm"
import { db } from "#db"
import { userTable } from "#schema"
import { isUuidString } from "#lib/server/idp-directory.ts"

export type CallerPrincipal = {
  readonly subjectId: string | null
  readonly isOwner: boolean
}

const NO_PRINCIPAL: CallerPrincipal = { subjectId: null, isOwner: false }

export async function resolveCallerPrincipal(
  tenantId: string,
  principalId: string | null | undefined,
): Promise<CallerPrincipal> {
  const principal = principalId?.trim()
  if (!principal || !isUuidString(principal)) return NO_PRINCIPAL

  const [user] = await db()
    .select({ idpUserId: userTable.idpUserId, enabled: userTable.enabled, isOwner: userTable.isOwner })
    .from(userTable)
    .where(and(eq(userTable.tenantId, tenantId), eq(userTable.id, principal)))
    .limit(1)

  if (!user || !user.enabled) return NO_PRINCIPAL

  const subject = user.idpUserId?.trim()
  return { subjectId: subject && subject.length > 0 ? subject : null, isOwner: user.isOwner === true }
}

export async function resolveIdpSubjectForPrincipal(
  tenantId: string,
  principalId: string | null | undefined,
): Promise<string | null> {
  return (await resolveCallerPrincipal(tenantId, principalId)).subjectId
}
