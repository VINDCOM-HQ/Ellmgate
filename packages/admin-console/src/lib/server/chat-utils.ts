import { and, eq } from "drizzle-orm"
import { db } from "#db"
import { userTable, chatSessionTable } from "#schema"
import type { AuthContext } from "#lib/server/auth.ts"
import { ApiError } from "#lib/server/api-utils.ts"
import { subjectMatcher } from "#lib/server/subject-matcher.ts"
import { isServiceIdentity } from "#lib/server/service-principal.ts"
import { CONSOLE_SUBJECT_SPACE } from "#lib/server/subject-space.ts"

const ENCODING = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"

export function generateSortKey(): string {
  const now = Date.now()
  let ts = ""
  let t = now
  for (let i = 0; i < 10; i++) {
    ts = ENCODING[t % 32]! + ts
    t = Math.floor(t / 32)
  }
  let rand = ""
  for (let i = 0; i < 16; i++) {
    rand += ENCODING[Math.floor(Math.random() * 32)]!
  }
  return ts + rand
}

export async function resolveUserId(auth: AuthContext): Promise<string> {
  if (isServiceIdentity(auth.userId)) {
    throw new ApiError(403, "Service accounts cannot sign in")
  }
  if (auth.subjectSpace === undefined) throw new ApiError(401, "Authentication failed")
  const matcher = subjectMatcher(auth.userId, auth.subjectSpace)
  const [user] =
    matcher === null
      ? []
      : await db()
          .select({ id: userTable.id, enabled: userTable.enabled })
          .from(userTable)
          .where(and(eq(userTable.tenantId, auth.tenantId), matcher))
          .limit(1)

  if (!user) {
    if (auth.subjectSpace === CONSOLE_SUBJECT_SPACE) throw new ApiError(401, "Authentication failed")
    const displayName = auth.email.split("@")[0] ?? "User"
    const [created] = await db()
      .insert(userTable)
      .values({
        tenantId: auth.tenantId,
        entraObjectId: auth.userId,
        idpUserId: auth.userId,
        email: auth.email,
        displayName,
        enabled: true,
        lastLoginAt: new Date(),
      })
      .onConflictDoUpdate({
        target: [userTable.tenantId, userTable.idpUserId],
        set: { email: auth.email, displayName, entraObjectId: auth.userId, lastLoginAt: new Date() },
      })
      .returning({ id: userTable.id, enabled: userTable.enabled })
    if (!created!.enabled) {
      throw new ApiError(403, "This user account is disabled", "user_disabled")
    }
    return created!.id
  }
  if (!user.enabled) {
    throw new ApiError(403, "This user account is disabled", "user_disabled")
  }
  return user.id
}

export async function verifySessionOwnership(
  sessionId: string,
  tenantId: string,
  userId: string,
): Promise<typeof chatSessionTable.$inferSelect> {
  const [session] = await db()
    .select()
    .from(chatSessionTable)
    .where(
      and(
        eq(chatSessionTable.id, sessionId),
        eq(chatSessionTable.tenantId, tenantId),
        eq(chatSessionTable.userId, userId),
      ),
    )
    .limit(1)

  if (!session) {
    throw new ApiError(404, "Session not found")
  }
  return session
}
