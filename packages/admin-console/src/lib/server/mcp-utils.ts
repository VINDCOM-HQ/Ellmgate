import { readTenantField } from "#lib/server/secret-fields.ts"
import { describeTenantCredential, type McpTenantCredentialStatusView } from "#lib/server/mcp-tenant-credential-read.ts"
import { ManagedMcpServer } from "@vindcom/platform-core/schemas/mcp-server"

export const MASKED_SENTINEL = "••••••"

export interface McpServerRowLike {
  id: string
  name: string
  type: string
  url: string | null
}

export function toManagedMcpServer(row: McpServerRowLike): ManagedMcpServer.Managed {
  return {
    id: row.id,
    name: row.name,
    type: "remote",
    ...(row.url ? { url: row.url } : {}),
  }
}

type MaskableMcpServer = Parameters<typeof describeTenantCredential>[0] & {
  secretsEnc?: string | null
  headersEnc?: string | null
}

function maskKeys(values: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.keys(values).map((key) => [key, MASKED_SENTINEL]))
}

export async function maskSecrets<T extends MaskableMcpServer>(
  server: T,
  tenantId: string,
): Promise<
  Omit<T, "secretsEnc" | "headersEnc" | "tenantCredentialEnc"> &
    McpTenantCredentialStatusView & { secrets: Record<string, string>; headers: Record<string, string> }
> {
  const { secretsEnc, headersEnc, tenantCredentialEnc: _tenantCredentialEnc, ...rest } = server
  const secrets = await readTenantField<Record<string, string>>(secretsEnc, tenantId, {}, "mcp_server.secrets")
  const headers = await readTenantField<Record<string, string>>(headersEnc, tenantId, {}, "mcp_server.headers")
  return {
    ...rest,
    ...describeTenantCredential(server),
    secrets: maskKeys(secrets),
    headers: maskKeys(headers),
  }
}
