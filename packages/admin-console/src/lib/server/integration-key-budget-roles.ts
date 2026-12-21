import { and, eq } from "drizzle-orm"
import { db } from "#db"
import { userTable } from "#schema"
import { resolveMatchedRoleIdsForSubject } from "#lib/server/subject-role-resolution.ts"
import { INTEGRATION_IDP_PREFIX } from "#lib/server/integration-service-user.ts"
import { ReservedGroups } from "@vindcom/platform-core/security/reserved-groups"

export type IntegrationKeyRoleSource = {
  readonly assignedUserId: string | null
  readonly roleIds: readonly string[]
}

type RoleSubjectRow = {
  readonly id: string
  readonly idpUserId: string | null
  readonly idpGroupsSnapshot: string[] | null
  readonly isOwner: boolean | null
}

function rolesOfSubject(tenantId: string, user: RoleSubjectRow): Promise<string[]> {
  const subjectId = user.idpUserId?.trim() || user.id
  return resolveMatchedRoleIdsForSubject({
    tenantId,
    subjectId,
    groups: ReservedGroups.forSubject({ isOwner: user.isOwner, externalGroups: user.idpGroupsSnapshot }),
  })
}

async function assignedUserRoleIds(tenantId: string, userId: string): Promise<readonly string[]> {
  const [user] = await db()
    .select({
      id: userTable.id,
      idpUserId: userTable.idpUserId,
      idpGroupsSnapshot: userTable.idpGroupsSnapshot,
      isOwner: userTable.isOwner,
    })
    .from(userTable)
    .where(and(eq(userTable.tenantId, tenantId), eq(userTable.id, userId)))
    .limit(1)
  if (!user) return []
  return rolesOfSubject(tenantId, user)
}

export async function integrationKeyBudgetRoleIds(tenantId: string, key: IntegrationKeyRoleSource): Promise<string[]> {
  if (key.assignedUserId === null) return [...key.roleIds]
  const userRoleIds = await assignedUserRoleIds(tenantId, key.assignedUserId)
  return [...new Set([...key.roleIds, ...userRoleIds])]
}

export type ActingPerson =
  | { readonly kind: "person"; readonly roleIds: readonly string[] }
  | { readonly kind: "integration" }
  | { readonly kind: "unavailable" }

export async function actingPerson(tenantId: string, userId: string): Promise<ActingPerson> {
  const [user] = await db()
    .select({
      id: userTable.id,
      enabled: userTable.enabled,
      idpUserId: userTable.idpUserId,
      idpGroupsSnapshot: userTable.idpGroupsSnapshot,
      isOwner: userTable.isOwner,
    })
    .from(userTable)
    .where(and(eq(userTable.tenantId, tenantId), eq(userTable.id, userId)))
    .limit(1)
  if (!user || !user.enabled) return { kind: "unavailable" }
  if ((user.idpUserId ?? "").startsWith(INTEGRATION_IDP_PREFIX)) return { kind: "integration" }
  return { kind: "person", roleIds: await rolesOfSubject(tenantId, user) }
}
