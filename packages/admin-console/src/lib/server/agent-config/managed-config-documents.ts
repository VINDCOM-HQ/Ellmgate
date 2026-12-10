import type { policyTable } from "#schema"
import { DocumentSettings } from "@vindcom/platform-core/schemas/document-settings"
import { ATTACHMENT_POLICY_TYPE } from "#lib/attachment-policy.ts"
import { effectiveAttachmentPolicy, type StoredAttachmentPolicy } from "#lib/server/attachment-policy-rules.ts"
import { logger } from "#lib/server/server-logger.ts"

type PolicyRow = Pick<typeof policyTable.$inferSelect, "id" | "type" | "enabled" | "rules">

export type DocumentPreviewInputs = {
  readonly pagePreviewsToModel: boolean
  readonly documentRenderingLicensed: boolean
  readonly policies: readonly PolicyRow[]
}

function enabledAttachmentPolicies(policies: readonly PolicyRow[]): StoredAttachmentPolicy[] {
  return policies
    .filter((policy) => policy.type === ATTACHMENT_POLICY_TYPE && policy.enabled)
    .map((policy) => ({ id: policy.id, rules: policy.rules }))
}

function warnUnreadablePolicy(policyId: string): void {
  logger.warn("attachment policy rule unreadable: page previews are not sent to the model", { policyId })
}

export function agentDocuments(inputs: DocumentPreviewInputs): DocumentSettings.Managed | undefined {
  const attachments = effectiveAttachmentPolicy(enabledAttachmentPolicies(inputs.policies), warnUnreadablePolicy)
  return DocumentSettings.toManaged({
    adminSwitch: inputs.pagePreviewsToModel,
    licensed: inputs.documentRenderingLicensed,
    attachmentsEnabled: attachments.enabled,
    allowedMimeTypes: attachments.allowedMimeTypes,
    maxFileCount: attachments.maxFileCount,
  })
}
