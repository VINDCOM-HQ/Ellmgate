import {
  MCP_CREDENTIAL_MODE_OPTIONS,
  toSelectableMcpCredentialMode,
  type McpSelectableCredentialMode,
} from "#lib/mcp-credential-modes.ts"
import type { McpServer } from "./mcp-server-types"

export interface McpServerAuthenticationView {
  readonly label: string
  readonly badgeClass: string
  readonly detail: string
  readonly title: string
  readonly needsAttention: boolean
}

const BADGE_BY_MODE: Record<McpSelectableCredentialMode, string> = {
  per_user_oauth: "badge-purple",
  tenant_shared: "badge-amber",
  none: "badge-gray",
}

const TITLE_BY_MODE: Record<McpSelectableCredentialMode, string> = {
  per_user_oauth:
    "Each person authorises with their own account. This deployment stores no credential of its own for this server.",
  tenant_shared: "One key this deployment holds, used by everyone who reaches this server.",
  none: "This endpoint needs no credential. Any header below is routing information, not a secret.",
}

const SHARED_KEY_MISSING_TITLE =
  "This server is set to authenticate with one shared key, but no key has been stored yet, so it cannot connect."

const LABEL_BY_MODE = new Map(MCP_CREDENTIAL_MODE_OPTIONS.map((option) => [option.value, option.label] as const))

function countLabel(value: number, unit: string): string {
  return `${value} ${unit}${value === 1 ? "" : "s"}`
}

function configuredParts(server: McpServer): string[] {
  const parts: string[] = []
  const variables = Object.keys(server.env ?? {}).length
  const secrets = Object.keys(server.secrets ?? {}).length
  const headers = Object.keys(server.headers ?? {}).length
  if (variables > 0) parts.push(countLabel(variables, "variable"))
  if (secrets > 0) parts.push(countLabel(secrets, "secret"))
  if (headers > 0) parts.push(countLabel(headers, "header"))
  return parts
}

function heldMaterial(mode: McpSelectableCredentialMode, hasTenantCredential: boolean): string[] {
  if (mode === "per_user_oauth") return ["Held by each person"]
  if (mode === "tenant_shared") return [hasTenantCredential ? "Key stored" : "No key stored yet"]
  return []
}

export function describeMcpServerAuthentication(server: McpServer): McpServerAuthenticationView {
  const mode = toSelectableMcpCredentialMode(server.credentialMode)
  const sharedKeyMissing = mode === "tenant_shared" && !server.hasTenantCredential
  return {
    label: LABEL_BY_MODE.get(mode) ?? "None",
    badgeClass: BADGE_BY_MODE[mode],
    detail: [...heldMaterial(mode, server.hasTenantCredential), ...configuredParts(server)].join(", "),
    title: sharedKeyMissing ? SHARED_KEY_MISSING_TITLE : TITLE_BY_MODE[mode],
    needsAttention: sharedKeyMissing,
  }
}
