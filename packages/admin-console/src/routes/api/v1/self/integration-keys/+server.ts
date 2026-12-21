import { randomUUID } from "node:crypto"
import { nowMs } from "@vindcom/admin-console-core/clock"
import { z } from "zod"
import { withTenantDbTransaction } from "#db"
import { integrationAccessKeyTable } from "#schema"
import { resolveActorUserId } from "#lib/server/actor-user.ts"
import { ApiError, handleError, parseBody } from "#lib/server/api-utils.ts"
import { requireRole } from "#lib/server/auth.ts"
import { recordCredentialChange } from "#lib/server/console-change.ts"
import { createdOnce } from "#lib/server/created-once.ts"
import {
  assertActivatableMcpServerNames,
  assertAssignableHumanUser,
  generateIntegrationPlaintextToken,
  hashIntegrationToken,
} from "#lib/server/integration-access-key.ts"
import { lockIntegrationKeyApprovalForIssuance } from "#lib/server/integration-key-approval.ts"
import { IntegrationKeyRoles } from "#lib/server/integration-key-roles.ts"
import { createIntegrationAgentRegistration } from "#lib/server/integration-service-user.ts"
import type { RequestHandler } from "./$types"

const IssueKey = z.strictObject({ approvalId: z.string().uuid() })

export const POST: RequestHandler = async ({ request }) => {
  try {
    const auth = await requireRole(request, "console_access")
    if (!auth.session) throw new ApiError(401, "A console session is required")
    const { approvalId } = await parseBody(request, IssueKey)
    return await createdOnce(
      "self.integration-keys",
      request,
      auth,
      { approvalId },
      async () => {
        const data = await withTenantDbTransaction(auth.tenantId, async (tx) => {
          const userId = await resolveActorUserId(auth)
          const approval =
            userId && (await lockIntegrationKeyApprovalForIssuance(tx, auth.tenantId, userId, approvalId))
          if (!userId || !approval) throw new ApiError(404, "integration approval not found")

          await assertAssignableHumanUser(auth.tenantId, userId)
          await IntegrationKeyRoles.assertAssignable(auth.tenantId, approval.roleIds)
          await assertActivatableMcpServerNames(auth.tenantId, approval.mcpServerNames)

          const id = randomUUID()
          const plaintextToken = await generateIntegrationPlaintextToken()
          const tokenHash = await hashIntegrationToken(plaintextToken)
          const expiresAt = new Date(nowMs() + approval.expiresInHours * 60 * 60 * 1000)
          const agentRegistrationId = await createIntegrationAgentRegistration({
            tenantId: auth.tenantId,
            userId,
            label: approval.label,
          })
          await tx.insert(integrationAccessKeyTable).values({
            id,
            tenantId: auth.tenantId,
            actingUserId: userId,
            assignedUserId: userId,
            approvalId,
            agentRegistrationId,
            tokenHash,
            label: approval.label,
            roleIds: approval.roleIds,
            allowedModelIds: approval.allowedModelIds,
            mcpServerNames: approval.mcpServerNames,
            rateLimitRpm: approval.rateLimitRpm,
            expiresAt,
            createdBy: userId,
          })
          await recordCredentialChange(auth, request, 201, {
            resource: "integration_access_key",
            resourceId: id,
            action: "integration_access_key.self_issue",
            fields: ["approvalId", "assignedUserId", "roleIds", "allowedModelIds", "mcpServerNames", "rateLimitRpm"],
            after: { expiresAt },
            details: { approvalId, policyId: approval.policyId },
          })
          return { id, plaintextToken, expiresAt: expiresAt.toISOString() }
        })
        return Response.json(
          { data },
          {
            status: 201,
            headers: { "Cache-Control": "no-store", Location: `/api/v1/integration-access-keys/${data.id}` },
          },
        )
      },
      { secretFields: ["plaintextToken"] },
    )
  } catch (error) {
    return handleError(error)
  }
}
