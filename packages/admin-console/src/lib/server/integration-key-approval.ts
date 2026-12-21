import { nowMs } from "@vindcom/admin-console-core/clock"
import { and, eq, gt, isNull, or } from "drizzle-orm"
import type { withTenantDbTransaction } from "#db"
import { integrationAccessKeyTable, integrationKeyApprovalTable, integrationKeyPolicyTable } from "#schema"
import { ApiError } from "./api-utils"

type TenantTransaction = Parameters<Parameters<typeof withTenantDbTransaction>[1]>[0]

export function activeIntegrationKeyApprovals(tx: TenantTransaction, tenantId: string, userId: string, id?: string) {
  return tx
    .select({
      id: integrationKeyApprovalTable.id,
      policyId: integrationKeyPolicyTable.id,
      label: integrationKeyPolicyTable.label,
      expiresInHours: integrationKeyPolicyTable.expiresInHours,
      roleIds: integrationKeyPolicyTable.roleIds,
      allowedModelIds: integrationKeyPolicyTable.allowedModelIds,
      mcpServerNames: integrationKeyPolicyTable.mcpServerNames,
      rateLimitRpm: integrationKeyPolicyTable.rateLimitRpm,
    })
    .from(integrationKeyApprovalTable)
    .innerJoin(
      integrationKeyPolicyTable,
      and(
        eq(integrationKeyPolicyTable.tenantId, tenantId),
        eq(integrationKeyPolicyTable.id, integrationKeyApprovalTable.policyId),
      ),
    )
    .where(
      and(
        eq(integrationKeyApprovalTable.tenantId, tenantId),
        eq(integrationKeyApprovalTable.userId, userId),
        eq(integrationKeyApprovalTable.enabled, true),
        eq(integrationKeyPolicyTable.enabled, true),
        id === undefined ? undefined : eq(integrationKeyApprovalTable.id, id),
      ),
    )
}

export async function findActiveIntegrationKeyApproval(
  tx: TenantTransaction,
  tenantId: string,
  userId: string,
  id: string,
  lock?: "share" | "update",
) {
  const query = activeIntegrationKeyApprovals(tx, tenantId, userId, id).limit(1)
  if (lock) {
    const [current] = await query
    if (!current) return undefined
    const [policy] = await tx
      .select({ id: integrationKeyPolicyTable.id })
      .from(integrationKeyPolicyTable)
      .where(
        and(
          eq(integrationKeyPolicyTable.tenantId, tenantId),
          eq(integrationKeyPolicyTable.id, current.policyId),
          eq(integrationKeyPolicyTable.enabled, true),
        ),
      )
      .for("share")
    if (!policy) return undefined
  }
  const [approval] = await (lock ? query.for(lock, { of: integrationKeyApprovalTable }) : query)
  return approval
}

export async function lockIntegrationKeyApprovalForIssuance(
  tx: TenantTransaction,
  tenantId: string,
  userId: string,
  approvalId: string,
) {
  const approval = await findActiveIntegrationKeyApproval(tx, tenantId, userId, approvalId, "update")
  if (!approval) return undefined
  const [activeKey] = await tx
    .select({ id: integrationAccessKeyTable.id })
    .from(integrationAccessKeyTable)
    .where(
      and(
        eq(integrationAccessKeyTable.tenantId, tenantId),
        eq(integrationAccessKeyTable.approvalId, approvalId),
        eq(integrationAccessKeyTable.revoked, false),
        or(isNull(integrationAccessKeyTable.expiresAt), gt(integrationAccessKeyTable.expiresAt, new Date(nowMs()))),
      ),
    )
    .limit(1)
  if (activeKey)
    throw new ApiError(409, "An active key already exists for this integration approval", "integration_key_exists")
  return approval
}
