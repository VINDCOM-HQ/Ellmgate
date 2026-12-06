import z from "zod"
import { HouseTimestamp } from "./house-timestamp"

export namespace ToolApprovalAudit {
  export const ACTIONS = [
    "gateway.tool_approval.covered_by_session",
    "gateway.tool_approval.allowed_once",
    "gateway.tool_approval.allowed_for_session",
    "gateway.tool_approval.denied",
    "gateway.tool_approval.timed_out",
    "gateway.tool_approval.abandoned",
    "gateway.tool_approval.unavailable",
  ] as const
  export const AUTH_METHODS = ["oidc", "integration_key", "service", "console_assertion"] as const
  export const NAME_MAX = 256

  export const Action = z.enum(ACTIONS)
  export type Action = z.infer<typeof Action>

  export const AuthMethod = z.enum(AUTH_METHODS)
  export type AuthMethod = z.infer<typeof AuthMethod>

  export const Event = z
    .strictObject({
      approvalId: z.string().uuid(),
      requestId: z.string().uuid(),
      action: Action,
      userId: z.string().uuid(),
      sessionId: z.string().uuid().nullable(),
      toolName: z.string().min(1).max(NAME_MAX),
      serverName: z.string().min(1).max(NAME_MAX),
      authMethod: AuthMethod,
      integrationKeyId: z.string().uuid().nullable(),
      occurredAt: HouseTimestamp.Schema,
    })
    .meta({ ref: "ToolApprovalAuditEvent" })
  export type Event = z.infer<typeof Event>
}
