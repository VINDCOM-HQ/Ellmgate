import { GatewayRecordsApi } from "@vindcom/platform-core/internal-api/gateway-records"
import { z } from "zod"
import { auditTrailTable } from "#schema"
import { requireGatewayService } from "#lib/server/gateway-auth.ts"
import { handleError } from "#lib/server/api-utils.ts"
import { gatewayDeploymentTenantId } from "#lib/server/gateway-tenant.ts"
import { recordGatewayChatMetrics } from "#lib/server/metric-collector.ts"
import { findAgentCallerUser } from "#lib/server/agent-caller.ts"
import { resolvePrimaryDepartmentAt } from "#lib/server/department-utils.ts"
import { readInternalIngest } from "#lib/server/internal-ingest.ts"
import { answerAuditOutcome, recordAuditOnce, type AuditWriter } from "#lib/server/audit-ingest-receipt.ts"
import { logger } from "#lib/server/server-logger.ts"
import type { RequestHandler } from "./$types"
import { signAuditRow } from "#lib/server/audit-signing.ts"
import { recordsFullAuditDetail } from "#lib/server/audit-detail-edition.ts"
import { reduceGatewayChatDetails } from "@vindcom/enterprise-core/audit/edition-detail"
import { CONSOLE_SUBJECT_SPACE } from "#lib/server/subject-space.ts"

const ROUTE_ID = "gateway.audit"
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
    userAgent: body.integrationKeyId ? undefined : body.userAgent,
    integrationKeyId: body.integrationKeyId,
    authMethod: body.authMethod,
    ...(!body.integrationKeyId && body.wireUserHash ? { wireUserHash: body.wireUserHash } : {}),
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
    const outcome = await recordAuditOnce(ROUTE_ID, tenantId, ingest, (writer, body) =>
      storeAuditEvent(writer, tenantId, body),
    )
    if (!outcome.replayed) await recordMetricsAfterAudit(tenantId, ingest.body)
    return answerAuditOutcome(ROUTE_ID, outcome)
  } catch (e) {
    return handleError(e)
  }
}

async function recordMetricsAfterAudit(tenantId: string, body: AuditEventBody): Promise<void> {
  try {
    await recordMetricsWhenRequested(tenantId, body)
  } catch (error) {
    logger.warn("gateway chat metrics were not recorded; the audit row is stored", {
      routeId: ROUTE_ID,
      errorName: error instanceof Error ? error.name : typeof error,
    })
  }
}

async function storeAuditEvent(
  writer: AuditWriter,
  tenantId: string,
  body: AuditEventBody,
): Promise<{ accepted: number }> {
  await writer.insert(auditTrailTable).values(
    await signAuditRow({
      tenantId,
      actorId: body.userId,
      actorEmail: body.integrationKeyId ? null : body.actorEmail,
      action: `gateway.chat.${body.outcome}`,
      resource: "llm_chat",
      resourceId: body.requestId,
      ipAddress: body.integrationKeyId ? null : body.ipAddress,
      details: reduceGatewayChatDetails(auditDetails(body), await recordsFullAuditDetail(tenantId)),
    }),
  )
  return { accepted: 1 }
}
