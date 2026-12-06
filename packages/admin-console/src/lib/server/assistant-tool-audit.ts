import { db } from "#db"
import { auditTrailTable } from "#schema"
import type { AuthContext } from "#lib/server/auth.ts"
import type { AssistantToolName } from "./assistant-tools"
import { reportAuditWriteFailure, signAuditRow } from "#lib/server/audit-signing.ts"

type AssistantToolAuditInput = {
  auth: AuthContext
  userId: string
  sessionId: string
  traceId: string
  toolName: AssistantToolName
  denied: boolean
  requestIp: string
}

export const ASSISTANT_TOOL_AUDIT_CONTEXT = "assistant_tool_call"

export async function recordAssistantToolAudit(input: AssistantToolAuditInput): Promise<void> {
  const action = input.denied ? `assistant.tool_call.${input.toolName}.denied` : `assistant.tool_call.${input.toolName}`

  try {
    await db()
      .insert(auditTrailTable)
      .values(
        await signAuditRow({
          tenantId: input.auth.tenantId,
          actorId: input.userId,
          actorEmail: input.auth.email,
          action,
          resource: "assistant_session",
          resourceId: input.sessionId,
          details: {
            eventDetails: {
              sessionId: input.sessionId,
              traceId: input.traceId,
              toolName: input.toolName,
            },
          },
          ipAddress: input.requestIp,
        }),
      )
  } catch (error) {
    reportAuditWriteFailure(ASSISTANT_TOOL_AUDIT_CONTEXT, input.auth.tenantId, error)
  }
}
