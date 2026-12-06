import { z } from "zod"
import { ApiError } from "./api-utils"
import type { McpAccessDecision, McpAccessSubject } from "./mcp-access"
import { validationError } from "@vindcom/platform-core/http/api-error"

export const simulateSubjectShape = {
  userId: z.uuid().optional(),
  integrationAccessKeyId: z.uuid().optional(),
  agentPersonaId: z.uuid().optional(),
  idpGroups: z.array(z.string().max(256)).max(64).optional(),
}

export interface SimulateSubjectInput {
  readonly userId?: string | undefined
  readonly integrationAccessKeyId?: string | undefined
  readonly agentPersonaId?: string | undefined
  readonly idpGroups?: string[] | undefined
}

export const EXACTLY_ONE_SUBJECT = { message: "specify exactly one subject" }

export function hasExactlyOneSubject(value: SimulateSubjectInput): boolean {
  return (
    [value.userId, value.integrationAccessKeyId, value.agentPersonaId].filter((entry) => typeof entry === "string")
      .length === 1
  )
}

export function toMcpAccessSubject(tenantId: string, input: SimulateSubjectInput): McpAccessSubject {
  if (input.userId) {
    return {
      tenantId,
      kind: "user",
      userId: input.userId,
      ...(input.idpGroups ? { idpGroups: input.idpGroups } : {}),
    }
  }
  if (input.integrationAccessKeyId) {
    return { tenantId, kind: "integration_access_key", integrationAccessKeyId: input.integrationAccessKeyId }
  }
  if (input.agentPersonaId) {
    return { tenantId, kind: "agent_persona", agentPersonaId: input.agentPersonaId }
  }
  throw validationError("subject", "Specify exactly one subject")
}

export function assertPrincipalResolvable(decision: McpAccessDecision): void {
  if (decision.principalStatus === "unknown") {
    throw new ApiError(403, "That principal does not exist in this deployment", "unknown_principal")
  }
  if (decision.principalStatus === "disabled") {
    throw new ApiError(403, "That principal is disabled", "principal_disabled")
  }
}
