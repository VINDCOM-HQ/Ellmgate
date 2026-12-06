import type { z } from "zod"
import { ConsoleCalleeApi } from "@vindcom/platform-core/internal-api/console-callee"
import { ConsoleGatewayContract } from "@vindcom/platform-core/internal-api/console-gateway"
import { InternalRoute } from "@vindcom/platform-core/internal-api/route"
import { ApiError } from "#lib/server/api-utils.ts"
import { gatewayServiceTarget } from "#lib/server/gateway-auth.ts"
import { readCappedResponseText } from "#lib/server/capped-response-text.ts"
import { houseHeaders } from "#lib/server/request-correlation.ts"

const PURGE_TIMEOUT_MS = 30_000
const MAX_PURGE_RESPONSE_BYTES = 65_536

export const MCP_CREDENTIAL_PURGE_UNAVAILABLE_CODE = "mcp_credential_purge_unavailable"
export const MCP_CREDENTIAL_PURGE_UNUSABLE_CODE = "mcp_credential_purge_unusable"

const UNAVAILABLE_MESSAGE =
  "The gateway could not be asked to purge this server's stored user credentials, so it has not been deleted. Try again once the gateway is reachable."
const UNUSABLE_MESSAGE =
  "The gateway's answer to the credential purge could not be read, so this server has not been deleted."

const PurgeResponseSchema = ConsoleCalleeApi.McpCredentialPurgeResponse

export type McpUpstreamRevocationOutcome = z.infer<typeof ConsoleCalleeApi.UpstreamRevocation>["outcome"]

export interface McpCredentialPurgeRequest {
  readonly mcpServerId: string
  readonly serverName: string | null
  readonly actor: string | null
  readonly fetchImpl?: typeof fetch
  readonly timeoutMs?: number
}

export interface McpCredentialsPurged {
  readonly status: "purged"
  readonly credentialsPurged: number
  readonly principalsAffected: number
  readonly upstreamRevocation: McpUpstreamRevocationOutcome
  readonly upstreamRevocationReason: ConsoleCalleeApi.UpstreamRevocationReason | null
  readonly upstreamTokensRevoked: number
  readonly upstreamTokensFailed: number
}

export interface McpCredentialPurgeSkipped {
  readonly status: "skipped"
  readonly reason: "gateway_not_configured"
}

export type McpCredentialPurgeResult = McpCredentialsPurged | McpCredentialPurgeSkipped

function purgeUrl(baseUrl: string, mcpServerId: string): string {
  return InternalRoute.urlFor(baseUrl, ConsoleGatewayContract.route("console.mcpServers.credentialPurges"), {
    mcpServerId,
  })
}

function purgeBody(request: McpCredentialPurgeRequest): Record<string, string> {
  const serverName = request.serverName?.trim() ?? ""
  const actor = request.actor?.trim() ?? ""
  return {
    ...(serverName ? { serverName } : {}),
    ...(actor ? { actor } : {}),
  }
}

export async function purgeMcpServerCredentials(request: McpCredentialPurgeRequest): Promise<McpCredentialPurgeResult> {
  const target = gatewayServiceTarget()
  if (target.status === "not_configured") {
    return { status: "skipped", reason: "gateway_not_configured" }
  }
  if (target.status === "misconfigured") {
    throw new ApiError(503, UNAVAILABLE_MESSAGE, MCP_CREDENTIAL_PURGE_UNAVAILABLE_CODE)
  }

  const send = request.fetchImpl ?? fetch
  let response: Response
  try {
    response = await send(purgeUrl(target.baseUrl, request.mcpServerId), {
      method: "POST",
      headers: {
        ...houseHeaders(),
        "Content-Type": "application/json",
        Accept: "application/json",
        Authorization: target.authorization,
      },
      body: JSON.stringify(purgeBody(request)),
      signal: AbortSignal.timeout(request.timeoutMs ?? PURGE_TIMEOUT_MS),
    })
  } catch {
    throw new ApiError(503, UNAVAILABLE_MESSAGE, MCP_CREDENTIAL_PURGE_UNAVAILABLE_CODE)
  }

  if (!response.ok) {
    throw new ApiError(503, UNAVAILABLE_MESSAGE, MCP_CREDENTIAL_PURGE_UNAVAILABLE_CODE)
  }

  let raw: string | null
  try {
    raw = await readCappedResponseText(response, MAX_PURGE_RESPONSE_BYTES)
  } catch {
    throw new ApiError(502, UNUSABLE_MESSAGE, MCP_CREDENTIAL_PURGE_UNUSABLE_CODE)
  }
  if (raw === null) throw new ApiError(502, UNUSABLE_MESSAGE, MCP_CREDENTIAL_PURGE_UNUSABLE_CODE)

  let document: unknown
  try {
    document = JSON.parse(raw)
  } catch {
    throw new ApiError(502, UNUSABLE_MESSAGE, MCP_CREDENTIAL_PURGE_UNUSABLE_CODE)
  }

  const parsed = PurgeResponseSchema.safeParse(document)
  if (!parsed.success || parsed.data.data.mcpServerId !== request.mcpServerId) {
    throw new ApiError(502, UNUSABLE_MESSAGE, MCP_CREDENTIAL_PURGE_UNUSABLE_CODE)
  }
  const purge = parsed.data.data

  return {
    status: "purged",
    credentialsPurged: purge.credentialsPurged,
    principalsAffected: purge.principalsAffected,
    upstreamRevocation: purge.upstreamRevocation.outcome,
    upstreamRevocationReason: purge.upstreamRevocation.reason,
    upstreamTokensRevoked: purge.upstreamRevocation.tokensRevoked,
    upstreamTokensFailed: purge.upstreamRevocation.tokensFailed,
  }
}
