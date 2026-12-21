import { and, eq } from "drizzle-orm"
import { db } from "#db"
import { userTable } from "#schema"
import { subjectMatcher } from "#lib/server/subject-matcher.ts"
import type { SubjectSpace } from "#lib/server/subject-space.ts"

export type CallerUser = { readonly id: string; readonly idpUserId: string | null }

export async function findCallerUser(
  tenantId: string,
  subject: string,
  space: SubjectSpace | undefined,
): Promise<CallerUser | undefined> {
  const matcher = space === undefined ? null : subjectMatcher(subject, space)
  if (matcher === null) return undefined
  const [user] = await db()
    .select({ id: userTable.id, idpUserId: userTable.idpUserId })
    .from(userTable)
    .where(and(eq(userTable.tenantId, tenantId), matcher))
    .limit(1)
  return user
}
