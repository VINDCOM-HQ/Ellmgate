import { GatewayRecordsApi } from "@vindcom/platform-core/internal-api/gateway-records"
import { z } from "zod"
import { db } from "#db"
import { auditTrailTable } from "#schema"
import { requireGatewayService } from "#lib/server/gateway-auth.ts"
import { handleError } from "#lib/server/api-utils.ts"
import { gatewayDeploymentTenantId } from "#lib/server/gateway-tenant.ts"
import { recordGatewayChatMetrics } from "#lib/server/metric-collector.ts"
import { findAgentCallerUser } from "#lib/server/agent-caller.ts"
import { resolvePrimaryDepartmentAt } from "#lib/server/department-utils.ts"
import { answerInternalIngest, readInternalIngest } from "#lib/server/internal-ingest.ts"
import type { RequestHandler } from "./$types"
import { signAuditRow } from "#lib/server/audit-signing.ts"
import { CONSOLE_SUBJECT_SPACE } from "#lib/server/subject-space.ts"

const MAX_ATTACHMENT_COUNT = 10_000
const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024 * 1024

type AuditEventBody = z.infer<typeof GatewayRecordsApi.AuditEvent>

function auditDetails(body: AuditEventBody) {
  return {
    modelId: body.modelId,
    providerId: body.providerId,
    promptTokens: body.promptTokens,
    completionTokens: body.completionTokens,
    durationMs: body.durationMs,
    userAgent: body.userAgent,
    integrationKeyId: body.integrationKeyId,
    authMethod: body.authMethod,
    ...(body.wireUserHash ? { wireUserHash: body.wireUserHash } : {}),
    ...(body.sessionId ? { sessionId: body.sessionId } : {}),
    ...(body.llmToolCallCount !== undefined ? { llmToolCallCount: body.llmToolCallCount } : {}),
    ...(body.attachmentCount !== undefined ? { attachmentCount: body.attachmentCount } : {}),
    ...(body.attachmentBytes !== undefined ? { attachmentBytes: body.attachmentBytes } : {}),
  }
}

async function recordMetricsWhenRequested(tenantId: string, body: AuditEventBody): Promise<void> {
  if (body.recordMetrics) {
    const now = new Date()
    const user = await findAgentCallerUser(tenantId, body.userId, CONSOLE_SUBJECT_SPACE)
    const department = user ? await resolvePrimaryDepartmentAt(tenantId, user.id, now) : null
    await recordGatewayChatMetrics(tenantId, body.outcome, now, {
      requestId: body.requestId,
      departmentId: department?.departmentId,
    })
  }
}

export const POST: RequestHandler = async ({ request }) => {
  try {
    requireGatewayService(request)
    const ingest = await readInternalIngest(request, GatewayRecordsApi.AuditEvent)
    const tenantId = await gatewayDeploymentTenantId()
    return await answerInternalIngest("gateway.audit", ingest, (body) => storeAuditEvent(tenantId, body))
  } catch (e) {
    return handleError(e)
  }
}

async function storeAuditEvent(tenantId: string, body: AuditEventBody): Promise<{ accepted: number }> {
  await db()
    .insert(auditTrailTable)
    .values(
      await signAuditRow({
        tenantId,
        actorId: body.userId,
        actorEmail: body.actorEmail,
        action: `gateway.chat.${body.outcome}`,
        resource: "llm_chat",
        resourceId: body.requestId,
        ipAddress: body.ipAddress,
        details: auditDetails(body),
      }),
    )

  await recordMetricsWhenRequested(tenantId, body)

  return { accepted: 1 }
}
