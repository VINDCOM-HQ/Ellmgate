import { and, eq, type SQL } from "drizzle-orm"
import { db } from "#db"
import { userTable } from "#schema"
import { subjectMatcher } from "./subject-matcher"
import type { SubjectSpace } from "./subject-space"

export type SubjectCaller = {
  readonly tenantId: string
  readonly userId: string
  readonly subjectSpace?: SubjectSpace
}

export function callerMatcher(subject: string | null | undefined, space: SubjectSpace | undefined): SQL | null {
  if (!subject || space === undefined) return null
  return subjectMatcher(subject, space)
}

export function tenantSubjectCondition(caller: SubjectCaller): SQL | null {
  const matcher = callerMatcher(caller.userId, caller.subjectSpace)
  return matcher === null ? null : (and(eq(userTable.tenantId, caller.tenantId), matcher) ?? null)
}

export async function tenantUserIdForSubject(caller: SubjectCaller): Promise<string | null> {
  const condition = tenantSubjectCondition(caller)
  if (condition === null) return null
  const [row] = await db().select({ id: userTable.id }).from(userTable).where(condition).limit(1)
  return row?.id ?? null
}
