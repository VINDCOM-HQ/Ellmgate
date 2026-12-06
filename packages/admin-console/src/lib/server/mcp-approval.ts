import type { McpApprovalState } from "@vindcom/platform-core/schemas/mcp-server"

export const MCP_SERVER_APPROVED_STATE = "approved" as const satisfies McpApprovalState

export const MCP_SERVER_ARCHIVED_STATE = "archived" as const satisfies McpApprovalState

export function resolveMcpServerApprovalState(current?: McpApprovalState | null): McpApprovalState {
  return current === MCP_SERVER_ARCHIVED_STATE ? MCP_SERVER_ARCHIVED_STATE : MCP_SERVER_APPROVED_STATE
}

export function mcpServerApprovalNeedsAttribution(current?: McpApprovalState | null): boolean {
  return resolveMcpServerApprovalState(current) === MCP_SERVER_APPROVED_STATE && current !== MCP_SERVER_APPROVED_STATE
}
