import { and, eq } from "drizzle-orm"
import { db } from "#db"
import { policyTable } from "#schema"
import { requireGatewayService } from "#lib/server/gateway-auth.ts"
import { handleError } from "#lib/server/api-utils.ts"
import { gatewayDeploymentTenantId } from "#lib/server/gateway-tenant.ts"
import { withNoStore } from "#lib/server/gateway-tenant-directory.ts"
import { internalData } from "#lib/server/internal-reply.ts"
import { logger } from "#lib/server/server-logger.ts"
import { ATTACHMENT_POLICY_TYPE } from "#lib/attachment-policy.ts"
import { effectiveAttachmentPolicy } from "#lib/server/attachment-policy-rules.ts"
import type { RequestHandler } from "./$types"

function warnUnreadablePolicy(policyId: string): void {
  logger.warn("attachment policy rule unreadable: attachments turned off", { policyId })
}

export const GET: RequestHandler = async ({ request }) => {
  try {
    requireGatewayService(request)

    const tenantId = await gatewayDeploymentTenantId()

    const policies = await db()
      .select({ id: policyTable.id, rules: policyTable.rules })
      .from(policyTable)
      .where(
        and(
          eq(policyTable.tenantId, tenantId),
          eq(policyTable.type, ATTACHMENT_POLICY_TYPE),
          eq(policyTable.enabled, true),
        ),
      )

    return internalData("gateway.attachmentPolicy", effectiveAttachmentPolicy(policies, warnUnreadablePolicy))
  } catch (e) {
    return withNoStore(handleError(e))
  }
}
