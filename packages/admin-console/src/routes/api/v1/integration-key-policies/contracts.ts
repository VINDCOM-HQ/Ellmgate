import { and, eq } from "drizzle-orm"
import { z } from "zod"
import { IntegrationAccessKey } from "@vindcom/platform-core/schemas/integration-access-key"
import { integrationKeyApprovalTable, integrationKeyPolicyTable } from "#schema"

const keyFields = IntegrationAccessKey.Create.shape

export const IntegrationPolicyId = z.string().uuid()
export const IntegrationApprovalId = z.string().uuid()
export const DisableIntegrationGrant = z.strictObject({ enabled: z.literal(false) })
export const CreateIntegrationApproval = z.strictObject({ userId: z.string().uuid() })

export const CreateIntegrationPolicy = z.strictObject({
  label: z.string().trim().min(1).max(255),
  roleIds: keyFields.roleIds.max(128),
  allowedModelIds: keyFields.allowedModelIds.unwrap().min(1).max(256),
  mcpServerNames: keyFields.mcpServerNames,
  rateLimitRpm: keyFields.rateLimitRpm,
  expiresInHours: z.number().int().min(1).max(8760),
})

export const policyFields = {
  id: integrationKeyPolicyTable.id,
  label: integrationKeyPolicyTable.label,
  roleIds: integrationKeyPolicyTable.roleIds,
  allowedModelIds: integrationKeyPolicyTable.allowedModelIds,
  mcpServerNames: integrationKeyPolicyTable.mcpServerNames,
  rateLimitRpm: integrationKeyPolicyTable.rateLimitRpm,
  expiresInHours: integrationKeyPolicyTable.expiresInHours,
  enabled: integrationKeyPolicyTable.enabled,
  createdAt: integrationKeyPolicyTable.createdAt,
  updatedAt: integrationKeyPolicyTable.updatedAt,
}

export const approvalFields = {
  id: integrationKeyApprovalTable.id,
  policyId: integrationKeyApprovalTable.policyId,
  userId: integrationKeyApprovalTable.userId,
  enabled: integrationKeyApprovalTable.enabled,
  createdAt: integrationKeyApprovalTable.createdAt,
  updatedAt: integrationKeyApprovalTable.updatedAt,
}

export function policyBinding(tenantId: string, id: string) {
  return and(eq(integrationKeyPolicyTable.tenantId, tenantId), eq(integrationKeyPolicyTable.id, id))
}

export function approvalPolicyBinding(tenantId: string, policyId: string) {
  return and(eq(integrationKeyApprovalTable.tenantId, tenantId), eq(integrationKeyApprovalTable.policyId, policyId))
}
