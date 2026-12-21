import { and, eq } from "drizzle-orm"
import { db } from "#db"
import { userTable } from "#schema"
import { applyIdpDepartmentRules, type IdpRuleAssignment } from "#lib/server/department-utils.ts"
import { ApiError } from "./api-utils"
import { isReservedHumanIdentity } from "./service-principal"

export type IdpBearerUser = {
  readonly tenantId: string
  readonly subject: string
  readonly email: string
  readonly displayName: string
  readonly groups: readonly string[]
}

export type IdpBearerUserDeps = {
  readonly insertNew: (user: IdpBearerUser) => Promise<{ readonly id: string } | undefined>
  readonly refresh: (user: IdpBearerUser) => Promise<void>
  readonly applyRules: (input: {
    readonly tenantId: string
    readonly userId: string
    readonly groupIds: readonly string[]
  }) => Promise<IdpRuleAssignment>
}

async function insertNew(user: IdpBearerUser): Promise<{ readonly id: string } | undefined> {
  const [created] = await db()
    .insert(userTable)
    .values({
      tenantId: user.tenantId,
      entraObjectId: user.subject,
      idpUserId: user.subject,
      email: user.email,
      displayName: user.displayName,
      enabled: true,
    })
    .onConflictDoNothing({ target: [userTable.tenantId, userTable.idpUserId] })
    .returning({ id: userTable.id })
  return created
}

async function refresh(user: IdpBearerUser): Promise<void> {
  await db()
    .update(userTable)
    .set({ email: user.email, displayName: user.displayName, entraObjectId: user.subject, lastLoginAt: new Date() })
    .where(and(eq(userTable.tenantId, user.tenantId), eq(userTable.idpUserId, user.subject)))
}

const DEPS: IdpBearerUserDeps = {
  insertNew,
  refresh,
  applyRules: applyIdpDepartmentRules,
}

export async function upsertIdpBearerUserWith(user: IdpBearerUser, deps: IdpBearerUserDeps): Promise<void> {
  if (isReservedHumanIdentity(user.subject)) throw new ApiError(403, "Service accounts cannot sign in")
  const created = await deps.insertNew(user)
  if (created === undefined) {
    await deps.refresh(user)
    return
  }
  if (user.groups.length > 0)
    await deps.applyRules({ tenantId: user.tenantId, userId: created.id, groupIds: user.groups })
}

export function upsertIdpBearerUser(user: IdpBearerUser): Promise<void> {
  return upsertIdpBearerUserWith(user, DEPS)
}
