import { and, eq } from "drizzle-orm"
import { db } from "#db"
import { userTable } from "#schema"
import { ApiError } from "#lib/server/api-utils.ts"
import { isUuidString } from "#lib/server/idp-directory.ts"
import { tenantUserIdForSubject } from "#lib/server/subject-user.ts"
import type { SubjectSpace } from "#lib/server/subject-space.ts"
import { validationError } from "@vindcom/platform-core/http/api-error"

interface ResolvedUser {
  id: string
  enabled: boolean
  suspendedAt: Date | null
  idpUserId: string
}

async function selectUserByTenantAndDbId(tenantId: string, userId: string): Promise<ResolvedUser | undefined> {
  const [user] = await db()
    .select({
      id: userTable.id,
      enabled: userTable.enabled,
      suspendedAt: userTable.suspendedAt,
      idpUserId: userTable.idpUserId,
    })
    .from(userTable)
    .where(and(eq(userTable.tenantId, tenantId), eq(userTable.id, userId)))
    .limit(1)
  return user
}

export async function resolveDbUserIdForTenant(
  tenantId: string,
  identity: string | null,
  subjectSpace: SubjectSpace | undefined,
): Promise<string | null> {
  if (!identity?.trim()) return null
  return tenantUserIdForSubject({ tenantId, userId: identity, subjectSpace })
}

export async function resolveGatewayUserId(tenantId: string, principalId: string): Promise<ResolvedUser> {
  if (!principalId.trim()) {
    throw validationError("userId", "Must not be empty")
  }
  const user = isUuidString(principalId) ? await selectUserByTenantAndDbId(tenantId, principalId) : undefined
  if (!user) throw new ApiError(404, "user not found")
  return user
}
