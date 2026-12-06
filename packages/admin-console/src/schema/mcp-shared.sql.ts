import { MCP_TOOL_SEVERITIES } from "@vindcom/platform-core/schemas/mcp-server"
export const mcpCredentialModes = ["none", "tenant_shared", "per_user_oauth", "ema", "identity_forward"] as const

export type McpCredentialMode = (typeof mcpCredentialModes)[number]

export const mcpApprovalStates = ["draft", "approved", "suspended", "archived"] as const

export type McpApprovalState = (typeof mcpApprovalStates)[number]

export const mcpHealthStatuses = [
  "unknown",
  "connecting",
  "connected",
  "disabled",
  "needs_auth",
  "needs_client_registration",
  "credential_error",
  "failed",
] as const

export type McpHealthStatus = (typeof mcpHealthStatuses)[number]

export const mcpClientRegistrationModes = ["pre_registered", "cimd", "dcr"] as const

export type McpClientRegistrationMode = (typeof mcpClientRegistrationModes)[number]

export const mcpGrantEffects = ["allow", "deny"] as const

export type McpGrantEffect = (typeof mcpGrantEffects)[number]

export const mcpPrincipalTypes = [
  "tenant_default",
  "role",
  "department",
  "agent_persona",
  "integration_access_key",
  "user",
] as const

export type McpPrincipalType = (typeof mcpPrincipalTypes)[number]

export const mcpToolApprovalStates = [
  "pending",
  "approved",
  "blocked",
  "drifted",
  "pending_description_review",
  "withdrawn",
] as const

export type McpToolApprovalState = (typeof mcpToolApprovalStates)[number]

export const mcpDiscoveryStatuses = ["pending", "synced", "error", "awaiting_credential"] as const

export type McpDiscoveryStatus = (typeof mcpDiscoveryStatuses)[number]

export const mcpCapabilityTypes = ["tool", "prompt", "resource", "resource_template"] as const

export type McpCapabilityType = (typeof mcpCapabilityTypes)[number]

export const mcpToolSeverities = MCP_TOOL_SEVERITIES

export type McpToolSeverity = (typeof mcpToolSeverities)[number]

export const MCP_GRANT_POLICY_VERSION = "mcp-grant-v1" as const

export const MCP_PROTOCOL_VERSION = "2025-11-25" as const

export const MCP_PROTOCOL_VERSION_MODERN = "2026-07-28" as const

export const SUPPORTED_MCP_PROTOCOL_VERSIONS = [MCP_PROTOCOL_VERSION_MODERN, MCP_PROTOCOL_VERSION] as const

export const MCP_WIRE_NAME_SEPARATOR = "__" as const

const MCP_SERVER_SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/

const MCP_TOOL_NAME_PATTERN = /^[A-Za-z0-9_.:-]{1,96}$/

export function isValidMcpServerSlug(value: string): boolean {
  return MCP_SERVER_SLUG_PATTERN.test(value)
}

export function isValidMcpToolName(value: string): boolean {
  return MCP_TOOL_NAME_PATTERN.test(value)
}

export function buildMcpWireName(slug: string, toolName: string): string {
  return `${slug}${MCP_WIRE_NAME_SEPARATOR}${toolName}`.toLowerCase()
}

export function splitMcpWireName(wireName: string): { slug: string; toolName: string } | undefined {
  const separatorIndex = wireName.indexOf(MCP_WIRE_NAME_SEPARATOR)
  if (separatorIndex <= 0) return undefined
  const slug = wireName.slice(0, separatorIndex)
  const toolName = wireName.slice(separatorIndex + MCP_WIRE_NAME_SEPARATOR.length)
  if (toolName.length === 0) return undefined
  return { slug, toolName }
}

export function resolveDestructiveHint(hint: boolean | null | undefined): boolean {
  return hint ?? true
}

export function resolveIdempotentHint(hint: boolean | null | undefined): boolean {
  return hint ?? false
}
