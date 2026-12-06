import { and, eq } from "drizzle-orm"
import { db } from "#db"
import { userTable } from "#schema"
import { assignPrimaryDepartment, resolveDepartmentFromIdpGroups } from "#lib/server/department-utils.ts"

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
  readonly departmentFor: (tenantId: string, groups: readonly string[]) => Promise<string | null>
  readonly assign: (input: {
    readonly tenantId: string
    readonly userId: string
    readonly departmentId: string
    readonly source: "idp_rule"
  }) => Promise<unknown>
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
  departmentFor: resolveDepartmentFromIdpGroups,
  assign: (input) => assignPrimaryDepartment(input),
}

export async function upsertIdpBearerUserWith(user: IdpBearerUser, deps: IdpBearerUserDeps): Promise<void> {
  const created = await deps.insertNew(user)
  if (created === undefined) {
    await deps.refresh(user)
    return
  }
  const departmentId = user.groups.length === 0 ? null : await deps.departmentFor(user.tenantId, user.groups)
  if (departmentId !== null)
    await deps.assign({ tenantId: user.tenantId, userId: created.id, departmentId, source: "idp_rule" })
}

export function upsertIdpBearerUser(user: IdpBearerUser): Promise<void> {
  return upsertIdpBearerUserWith(user, DEPS)
}
