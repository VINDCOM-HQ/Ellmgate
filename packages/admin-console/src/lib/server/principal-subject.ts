import { and, eq } from "drizzle-orm"
import { db } from "#db"
import { userTable } from "#schema"
import { isUuidString } from "#lib/server/idp-directory.ts"

export async function resolveIdpSubjectForPrincipal(
  tenantId: string,
  principalId: string | null | undefined,
): Promise<string | null> {
  const principal = principalId?.trim()
  if (!principal || !isUuidString(principal)) return null

  const [user] = await db()
    .select({ idpUserId: userTable.idpUserId, enabled: userTable.enabled })
    .from(userTable)
    .where(and(eq(userTable.tenantId, tenantId), eq(userTable.id, principal)))
    .limit(1)

  if (!user || !user.enabled) return null

  const subject = user.idpUserId?.trim()
  return subject && subject.length > 0 ? subject : null
}
