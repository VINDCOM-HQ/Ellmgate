import { eq } from "drizzle-orm"
import { db } from "#db"
import { policyTable, toolPermissionTable } from "#schema"
import type { PolicyCaller } from "#lib/policy-targeting.ts"
import { loadManagedPolicyBlock } from "#lib/server/policy-block-settings.ts"
import { resolveCallerPolicy, type ResolvedCallerPolicy } from "#lib/server/caller-tool-policy.ts"

export async function loadCallerPolicy(tenantId: string, caller: PolicyCaller): Promise<ResolvedCallerPolicy> {
  const [toolPermissions, policies, policyBlock] = await Promise.all([
    db().select().from(toolPermissionTable).where(eq(toolPermissionTable.tenantId, tenantId)),
    db().select().from(policyTable).where(eq(policyTable.tenantId, tenantId)),
    loadManagedPolicyBlock(tenantId),
  ])
  return resolveCallerPolicy({ toolPermissions, policies, policyBlock }, caller)
}
