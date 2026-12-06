import { MCP_TENANT_CREDENTIAL_MODE, type McpTenantCredentialInput } from "@vindcom/platform-core/schemas/mcp-server"
import { ApiError } from "#lib/server/api-utils.ts"
import { encryptTenantField } from "#lib/server/secret-fields.ts"

export interface McpTenantCredentialColumns {
  tenantCredentialEnc: string | null
  tenantCredentialHeader: string
  tenantCredentialScheme: string
  tenantCredentialUpdatedAt: Date | null
  tenantCredentialUpdatedBy: string | null
}

export function assertTenantCredentialAllowed(credentialMode: string): void {
  if (credentialMode === MCP_TENANT_CREDENTIAL_MODE) return
  throw new ApiError(
    422,
    `A shared credential can only be stored when credentialMode is ${MCP_TENANT_CREDENTIAL_MODE}`,
    "mcp_tenant_credential_mode_mismatch",
  )
}

export async function buildTenantCredentialColumns(
  input: McpTenantCredentialInput | null | undefined,
  context: { tenantId: string; userId: string | null; credentialMode: string },
): Promise<Partial<McpTenantCredentialColumns>> {
  if (input === undefined) return {}
  if (input === null) return clearTenantCredentialColumns(context.userId)

  assertTenantCredentialAllowed(context.credentialMode)

  return {
    tenantCredentialEnc: await encryptTenantField(
      { value: input.value.trim() },
      context.tenantId,
      "mcp_server.tenant_credential",
    ),
    tenantCredentialHeader: input.headerName,
    tenantCredentialScheme: input.scheme,
    tenantCredentialUpdatedAt: new Date(),
    tenantCredentialUpdatedBy: context.userId,
  }
}

export function clearTenantCredentialColumns(userId: string | null): Partial<McpTenantCredentialColumns> {
  return {
    tenantCredentialEnc: null,
    tenantCredentialUpdatedAt: new Date(),
    tenantCredentialUpdatedBy: userId,
  }
}
