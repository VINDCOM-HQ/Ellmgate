import z from "zod"
import { HouseTimestamp } from "./house-timestamp"
import { PolicyRefusalClasses } from "./policy-refusal-classes"

export namespace ToolApprovalAudit {
  export const ACTIONS = [
    "gateway.tool_approval.covered_by_session",
    "gateway.tool_approval.allowed_once",
    "gateway.tool_approval.allowed_for_session",
    "gateway.tool_approval.denied",
    "gateway.tool_approval.timed_out",
    "gateway.tool_approval.abandoned",
    "gateway.tool_approval.unavailable",
    "gateway.tool_approval.policy_denied",
    "gateway.tool_approval.repeated_block",
    "gateway.tool_approval.policy_hold_acknowledged",
    "gateway.tool_approval.block_count_unavailable",
  ] as const
  export const AUTH_METHODS = ["oidc", "integration_key", "service", "console_assertion"] as const
  export const NAME_MAX = 256
  export const BLOCKS_MAX = 10_000
  export const BLOCK_LIMIT_MAX = 10

  export const POLICY_DENIED = "gateway.tool_approval.policy_denied"
  export const REPEATED_BLOCK = "gateway.tool_approval.repeated_block"
  export const HOLD_ACKNOWLEDGED = "gateway.tool_approval.policy_hold_acknowledged"
  export const BLOCK_COUNT_UNAVAILABLE = "gateway.tool_approval.block_count_unavailable"

  const CLASSED_ACTIONS: readonly string[] = [POLICY_DENIED, REPEATED_BLOCK, HOLD_ACKNOWLEDGED]
  const CLASS_REQUIRED_ACTIONS: readonly string[] = [REPEATED_BLOCK, HOLD_ACKNOWLEDGED]
  const TOOL_FREE_ACTIONS: readonly string[] = [HOLD_ACKNOWLEDGED, BLOCK_COUNT_UNAVAILABLE]

  export const Action = z.enum(ACTIONS)
  export type Action = z.infer<typeof Action>

  export const AuthMethod = z.enum(AUTH_METHODS)
  export type AuthMethod = z.infer<typeof AuthMethod>

  export const RefusalClass = z
    .string()
    .refine((id) => PolicyRefusalClasses.CLASSES.some((entry) => entry.id === id), "unknown refusal class")

  const Name = z.string().min(1).max(NAME_MAX)

  type Shape = {
    action: Action
    toolName: string | null
    serverName: string | null
    refusalClass?: string
    blocks?: number
    blockLimit?: number
  }

  function policyIssues(event: Shape): string[] {
    const issues: string[] = []
    const toolFree = TOOL_FREE_ACTIONS.includes(event.action)
    if (!toolFree && (event.toolName === null || event.serverName === null)) {
      issues.push("only a policy hold acknowledgement or an unavailable block counter may omit the tool and server")
    }
    if (event.action === BLOCK_COUNT_UNAVAILABLE && (event.toolName !== null || event.serverName !== null)) {
      issues.push("an unavailable block counter names no tool or server")
    }
    if (event.refusalClass !== undefined && !CLASSED_ACTIONS.includes(event.action)) {
      issues.push("only a policy block event carries a refusal class")
    }
    if (event.refusalClass === undefined && CLASS_REQUIRED_ACTIONS.includes(event.action)) {
      issues.push("a repeated block and a hold acknowledgement carry the refusal class")
    }
    const repeated = event.action === REPEATED_BLOCK
    const counted = event.blocks !== undefined && event.blockLimit !== undefined
    const partlyCounted = event.blocks !== undefined || event.blockLimit !== undefined
    if (repeated !== counted || (!repeated && partlyCounted)) {
      issues.push("only a repeated block carries the block count and limit")
    }
    if (counted && (event.blocks ?? 0) < (event.blockLimit ?? 0)) {
      issues.push("a repeated block is recorded only at the session limit")
    }
    return issues
  }

  export const Event = z
    .strictObject({
      approvalId: z.string().uuid(),
      requestId: z.string().uuid(),
      action: Action,
      userId: z.string().uuid(),
      sessionId: z.string().uuid().nullable(),
      toolName: Name.nullable(),
      serverName: Name.nullable(),
      authMethod: AuthMethod,
      integrationKeyId: z.string().uuid().nullable(),
      occurredAt: HouseTimestamp.Schema,
      refusalClass: RefusalClass.optional(),
      blocks: z.number().int().min(1).max(BLOCKS_MAX).optional(),
      blockLimit: z.number().int().min(1).max(BLOCK_LIMIT_MAX).optional(),
    })
    .superRefine((event, context) => {
      for (const message of policyIssues(event)) context.addIssue({ code: "custom", message })
    })
    .meta({ ref: "ToolApprovalAuditEvent" })
  export type Event = z.infer<typeof Event>
}
