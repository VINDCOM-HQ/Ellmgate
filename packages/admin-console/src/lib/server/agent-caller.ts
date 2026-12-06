import { and, eq } from "drizzle-orm"
import { db } from "#db"
import { userTable } from "#schema"
import { ApiError } from "@vindcom/platform-core/http/api-error"
import { subjectMatcher } from "#lib/server/subject-matcher.ts"
import type { SubjectSpace } from "#lib/server/subject-space.ts"

export interface AgentCallerUser {
  id: string
  email: string
  displayName: string
  suspendedAt: Date | null
}

export async function findAgentCallerUser(
  tenantId: string,
  subject: string,
  space: SubjectSpace | undefined,
): Promise<AgentCallerUser | undefined> {
  if (space === undefined) throw new ApiError(401, "Authentication failed")
  const matcher = subjectMatcher(subject, space)
  if (matcher === null) return undefined
  const [user] = await db()
    .select({
      id: userTable.id,
      email: userTable.email,
      displayName: userTable.displayName,
      suspendedAt: userTable.suspendedAt,
    })
    .from(userTable)
    .where(and(eq(userTable.tenantId, tenantId), matcher))
    .limit(1)
  return user
}

type AgentCallerWriter = Pick<ReturnType<typeof db>, "insert">

export async function provisionAgentCaller(
  tenantId: string,
  caller: { readonly subject: string; readonly email: string },
  writer: AgentCallerWriter = db(),
): Promise<typeof userTable.$inferSelect> {
  const displayName = caller.email.split("@")[0] || "User"
  const [created] = await writer
    .insert(userTable)
    .values({
      tenantId,
      entraObjectId: caller.subject,
      idpUserId: caller.subject,
      email: caller.email,
      displayName,
      enabled: true,
      lastLoginAt: new Date(),
    })
    .onConflictDoUpdate({
      target: [userTable.tenantId, userTable.idpUserId],
      set: { email: caller.email, displayName, entraObjectId: caller.subject, lastLoginAt: new Date() },
    })
    .returning()
  if (!created) throw new Error("The agent caller could not be provisioned")
  return created
}
