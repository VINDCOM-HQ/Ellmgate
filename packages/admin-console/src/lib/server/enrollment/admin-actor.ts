import { and, eq } from "drizzle-orm"
import { db } from "#db"
import { userTable } from "#schema"
import type { AuthContext } from "#lib/server/auth.ts"
import { subjectMatcher } from "#lib/server/subject-matcher.ts"
import { SYSTEM_AUDIT_ACTOR_ID } from "#lib/server/audit-constants.ts"

export type AdminActor = {
  readonly userUuid: string | null
  readonly auditId: string
  readonly email: string | null
  readonly authSource: string | null
  readonly isOwner: boolean
}

async function actorRow(auth: AuthContext) {
  if (auth.subjectSpace === undefined) return undefined
  const matcher = subjectMatcher(auth.userId, auth.subjectSpace)
  if (matcher === null) return undefined
  const [row] = await db()
    .select({ id: userTable.id, email: userTable.email, authSource: userTable.authSource, isOwner: userTable.isOwner })
    .from(userTable)
    .where(and(eq(userTable.tenantId, auth.tenantId), matcher))
    .limit(1)
  return row
}

export async function resolveAdminActor(auth: AuthContext): Promise<AdminActor> {
  const row = await actorRow(auth)
  return {
    userUuid: row?.id ?? null,
    auditId: row?.id ?? SYSTEM_AUDIT_ACTOR_ID,
    email: row?.email ?? (auth.email || null),
    authSource: row?.authSource ?? null,
    isOwner: row?.isOwner ?? false,
  }
}
