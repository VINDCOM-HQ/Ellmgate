import { and, eq } from "drizzle-orm"
import { db } from "#db"
import { userTable } from "#schema"
import { subjectMatcher } from "./subject-matcher"
import type { AuthContext } from "./auth"

export async function resolveActorUserId(auth: AuthContext): Promise<string | null> {
  if (auth.subjectSpace === undefined) return null
  const matcher = subjectMatcher(auth.userId, auth.subjectSpace)
  if (matcher === null) return null
  const [row] = await db()
    .select({ id: userTable.id })
    .from(userTable)
    .where(and(eq(userTable.tenantId, auth.tenantId), matcher))
    .limit(1)
  return row?.id ?? null
}
