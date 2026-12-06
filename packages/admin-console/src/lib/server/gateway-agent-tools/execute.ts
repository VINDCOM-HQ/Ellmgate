import { gatewayToolByName } from "./definitions"
import { executeSubagentTask } from "./subagent-task"
import { validationError } from "@vindcom/platform-core/http/api-error"

export interface GatewayAgentToolContext {
  tenantId: string
  userDbId: string
  roleIds: string[]
  departmentIds: string[]
  callerPersonaName?: string
  providerId?: string
  modelId?: string
}

export async function executeGatewayAgentTool(
  toolName: string,
  rawArguments: string,
  ctx: GatewayAgentToolContext,
): Promise<string> {
  if (toolName === "task") {
    return executeSubagentTask(ctx, rawArguments)
  }

  if (!gatewayToolByName(toolName)) {
    throw new Error(`Unknown gateway tool: ${toolName}`)
  }

  throw validationError("toolName", "This tool is executed by the gateway and is not available here")
}

export function isGatewayToolFeatureEnabled(toolName: string): boolean {
  switch (toolName) {
    case "task":
    case "websearch":
    case "webfetch":
      return true
    default:
      return false
  }
}

export async function isGatewayToolTenantEnabled(toolName: string, _tenantId: string): Promise<boolean> {
  return isGatewayToolFeatureEnabled(toolName)
}
