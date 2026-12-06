import { db } from "#db"
import { userTable } from "#schema"
import { tenantSubjectCondition, type SubjectCaller } from "#lib/server/subject-user.ts"

export type OwnerContext = {
  readonly userUuid: string
  readonly email: string
  readonly authSource: string
  readonly isOwner: boolean
}

export async function resolveOwner(caller: SubjectCaller): Promise<OwnerContext | null> {
  const condition = tenantSubjectCondition(caller)
  if (condition === null) return null
  const [row] = await db()
    .select({
      id: userTable.id,
      email: userTable.email,
      authSource: userTable.authSource,
      isOwner: userTable.isOwner,
      enabled: userTable.enabled,
    })
    .from(userTable)
    .where(condition)
    .limit(1)
  if (!row || !row.enabled) return null
  return { userUuid: row.id, email: row.email, authSource: row.authSource, isOwner: row.isOwner }
}
