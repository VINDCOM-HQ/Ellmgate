import { and, eq, inArray } from "drizzle-orm"
import { db } from "#db"
import { roleTable, userTable } from "#schema"
import { AgentsMd } from "@vindcom/platform-core/schemas/agents-md"
import { ApiError } from "#lib/server/api-utils.ts"
import { resolveMatchedRoleIdsForSubject } from "#lib/server/subject-role-resolution.ts"
import { resolveEffectiveAgentsMd } from "./resolve"
import { validationError } from "@vindcom/platform-core/http/api-error"
import { ReservedGroups } from "@vindcom/platform-core/security/reserved-groups"

export type AgentsMdEffectiveView = {
  readonly user: { readonly id: string; readonly displayName: string; readonly email: string }
  readonly matchedRoles: { readonly id: string; readonly name: string }[]
  readonly groupsTested: string[]
  readonly effective: {
    readonly templateId: string
    readonly name: string
    readonly sha256: string
    readonly bytes: number
    readonly source: AgentsMd.Source
    readonly roleId?: string
  } | null
}

const MAX_TEST_GROUPS = 50
const MAX_GROUP_LENGTH = 512

export function parseTestGroups(raw: string | null): string[] {
  if (!raw) return []
  const groups = [...new Set(raw.split(",").map((group) => group.trim()))].filter((group) => group.length > 0)
  if (groups.length > MAX_TEST_GROUPS)
    throw validationError("groups", `At most ${MAX_TEST_GROUPS} groups can be tested`)
  if (groups.some((group) => group.length > MAX_GROUP_LENGTH || AgentsMd.hasControlCharacters(group))) {
    throw validationError("groups", "Each group must be short and printable")
  }
  return groups
}

export async function resolveAgentsMdEffectiveForUser(
  tenantId: string,
  userId: string,
  groups: readonly string[],
): Promise<AgentsMdEffectiveView> {
  const [user] = await db()
    .select({
      id: userTable.id,
      displayName: userTable.displayName,
      email: userTable.email,
      idpUserId: userTable.idpUserId,
      idpGroupsSnapshot: userTable.idpGroupsSnapshot,
      isOwner: userTable.isOwner,
    })
    .from(userTable)
    .where(and(eq(userTable.tenantId, tenantId), eq(userTable.id, userId)))
    .limit(1)
  if (!user) throw new ApiError(404, "User not found")

  const subjectGroups = ReservedGroups.forSubject({
    isOwner: user.isOwner,
    externalGroups: [...(user.idpGroupsSnapshot ?? []), ...groups],
  })
  const matchedRoleIds = await resolveMatchedRoleIdsForSubject({
    tenantId,
    subjectId: user.idpUserId,
    groups: [...new Set(subjectGroups)],
  })
  const matchedRoles =
    matchedRoleIds.length === 0
      ? []
      : await db()
          .select({ id: roleTable.id, name: roleTable.name })
          .from(roleTable)
          .where(and(eq(roleTable.tenantId, tenantId), inArray(roleTable.id, matchedRoleIds)))
  const effective = await resolveEffectiveAgentsMd({ tenantId, userId: user.id, matchedRoleIds })

  return {
    user: { id: user.id, displayName: user.displayName, email: user.email },
    matchedRoles,
    groupsTested: [...groups],
    effective: effective
      ? {
          templateId: effective.templateId,
          name: effective.name,
          sha256: effective.sha256,
          bytes: AgentsMd.contentByteLength(effective.content),
          source: effective.source,
          ...(effective.roleId ? { roleId: effective.roleId } : {}),
        }
      : null,
  }
}
