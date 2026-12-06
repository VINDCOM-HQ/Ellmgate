import { and, eq } from "drizzle-orm"
import { db } from "#db"
import { userTable } from "#schema"
import { isUuidString } from "#lib/server/idp-directory.ts"
import type { ScopedPolicyRow } from "#lib/server/policy-scope.ts"

export function anyPolicyTargetsUsers(policies: readonly Pick<ScopedPolicyRow, "userIds">[]): boolean {
  return policies.some((policy) => (policy.userIds ?? []).length > 0)
}

export async function enabledTenantUserId(tenantId: string, principalId: string | null): Promise<string | null> {
  const principal = principalId?.trim()
  if (!principal || !isUuidString(principal)) return null
  const [user] = await db()
    .select({ id: userTable.id, enabled: userTable.enabled })
    .from(userTable)
    .where(and(eq(userTable.tenantId, tenantId), eq(userTable.id, principal)))
    .limit(1)
  return user?.enabled ? user.id : null
}
