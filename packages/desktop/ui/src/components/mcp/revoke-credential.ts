import { engineApi, engineBaseUrl, engineReply } from "@/utils/engine-sdk"
import {
  mcpRevocationMessageKey,
  readMcpRevocationCode,
  type McpRevocationCode,
  type McpRevocationOutcome,
} from "./revocation"
import { refusalCodeOf, type McpFetch } from "./fetch-inventory"

const NOTHING_STORED_CODE = "mcp_credential_not_found"

export type RevokeMcpCredentialInput = {
  readonly baseUrl: string
  readonly fetch: McpFetch
  readonly serverName: string
  readonly signal?: AbortSignal
}

export async function revokeMcpCredential(input: RevokeMcpCredentialInput): Promise<McpRevocationOutcome> {
  const serverName = input.serverName.trim()
  if (!serverName) return refused(serverName, "mcp_server_unknown")
  if (!engineBaseUrl(input.baseUrl)) return refused(serverName, "mcp_gateway_unreachable")

  const api = engineApi(input)
  const reply = await engineReply(() => api.revokeMcpCredential({ serverName }, { signal: input.signal }))
  if (!reply) return refused(serverName, "mcp_gateway_unreachable")

  if (reply.status === 204) return { kind: "revoked", serverName, nothingStored: false }
  if (reply.status >= 200 && reply.status < 300) return refused(serverName, "mcp_revocation_unusable")

  const code = refusalCodeOf(reply)
  if (code === NOTHING_STORED_CODE) return { kind: "revoked", serverName, nothingStored: true }
  return refused(serverName, readMcpRevocationCode(code))
}

function refused(serverName: string, code: McpRevocationCode | undefined): McpRevocationOutcome {
  return { kind: "refused", serverName, code, messageKey: mcpRevocationMessageKey(code) }
}
