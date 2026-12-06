import {
  MCP_TENANT_CREDENTIAL_DEFAULT_HEADER,
  MCP_TENANT_CREDENTIAL_DEFAULT_SCHEME,
  MCP_TENANT_CREDENTIAL_MODE,
  buildMcpTenantCredentialHeaderValue,
} from "@vindcom/platform-core/schemas/mcp-server"
import { readTenantField } from "#lib/server/secret-fields.ts"

const CREDENTIAL_ENVELOPE_FALLBACK = { value: "" } as const

export interface McpTenantCredentialStatusView {
  hasTenantCredential: boolean
  tenantCredentialHeader: string
  tenantCredentialScheme: string
  tenantCredentialUpdatedAt: string | null
}

export function describeTenantCredential(row: {
  tenantCredentialEnc?: string | null
  tenantCredentialHeader?: string | null
  tenantCredentialScheme?: string | null
  tenantCredentialUpdatedAt?: Date | string | null
}): McpTenantCredentialStatusView {
  const updatedAt = row.tenantCredentialUpdatedAt
  return {
    hasTenantCredential: typeof row.tenantCredentialEnc === "string" && row.tenantCredentialEnc.length > 0,
    tenantCredentialHeader: row.tenantCredentialHeader ?? MCP_TENANT_CREDENTIAL_DEFAULT_HEADER,
    tenantCredentialScheme: row.tenantCredentialScheme ?? MCP_TENANT_CREDENTIAL_DEFAULT_SCHEME,
    tenantCredentialUpdatedAt:
      updatedAt instanceof Date ? updatedAt.toISOString() : typeof updatedAt === "string" ? updatedAt : null,
  }
}

export async function resolveTenantCredentialHeader(
  row: {
    credentialMode: string
    tenantCredentialEnc: string | null
    tenantCredentialHeader: string | null
    tenantCredentialScheme: string | null
  },
  tenantId: string,
): Promise<Record<string, string>> {
  if (row.credentialMode !== MCP_TENANT_CREDENTIAL_MODE) return {}
  if (!row.tenantCredentialEnc) return {}

  const envelope = await readTenantField<{ value: string }>(
    row.tenantCredentialEnc,
    tenantId,
    CREDENTIAL_ENVELOPE_FALLBACK,
    "mcp_server.tenant_credential",
  )
  const value = envelope.value?.trim() ?? ""
  if (value.length === 0) return {}

  const headerName = row.tenantCredentialHeader ?? MCP_TENANT_CREDENTIAL_DEFAULT_HEADER
  const scheme = row.tenantCredentialScheme ?? MCP_TENANT_CREDENTIAL_DEFAULT_SCHEME
  return { [headerName]: buildMcpTenantCredentialHeaderValue(scheme, value) }
}
