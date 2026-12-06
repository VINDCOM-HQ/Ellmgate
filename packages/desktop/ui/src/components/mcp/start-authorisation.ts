import { zStartMcpServerAuthorizationResponse } from "@ellmgate-ai/sdk/engine-zod"
import { engineApi, engineBaseUrl, engineReply } from "@/utils/engine-sdk"
import { settleLinkOpen, type LinkOpenOutcome } from "@/utils/open-link"
import {
  mcpAuthorisationMessageKey,
  mcpUnopenedMessageKey,
  parseMcpLaunchGrant,
  readMcpAuthorisationCode,
  type McpAuthorisationCode,
  type McpAuthorisationOutcome,
} from "./authorisation"
import { refusalCodeOf, type McpFetch } from "./fetch-inventory"

export type McpLaunchOpener = (url: string) => LinkOpenOutcome | Promise<LinkOpenOutcome>

export type StartMcpAuthorisationInput = {
  readonly baseUrl: string
  readonly fetch: McpFetch
  readonly serverName: string
  readonly openLink: McpLaunchOpener
  readonly nowMs?: number
  readonly signal?: AbortSignal
}

export async function startMcpAuthorisation(input: StartMcpAuthorisationInput): Promise<McpAuthorisationOutcome> {
  const serverName = input.serverName.trim()
  if (!serverName) return refused(serverName, "mcp_server_unknown")
  if (!engineBaseUrl(input.baseUrl)) return refused(serverName, "mcp_gateway_unreachable")

  const api = engineApi(input)
  const reply = await engineReply(() => api.startMcpServerAuthorization({ serverName }, { signal: input.signal }))
  if (!reply) return refused(serverName, "mcp_gateway_unreachable")
  if (reply.status < 200 || reply.status >= 300) {
    return refused(serverName, readMcpAuthorisationCode(refusalCodeOf(reply)))
  }

  const started = zStartMcpServerAuthorizationResponse.safeParse(reply.data)
  const parsed = parseMcpLaunchGrant(started.success ? started.data.data : undefined, input.nowMs ?? Date.now())
  if (parsed.kind === "refused") return refused(serverName, parsed.code)

  const opened = await settleLinkOpen(async () => input.openLink(parsed.grant.launchUrl))
  if (opened.kind === "blocked") {
    return { kind: "refused", serverName, code: undefined, messageKey: mcpUnopenedMessageKey(opened.reason) }
  }

  return { kind: "launched", serverName: parsed.grant.serverName, expiresAt: parsed.grant.expiresAt }
}

function refused(serverName: string, code: McpAuthorisationCode | undefined): McpAuthorisationOutcome {
  return { kind: "refused", serverName, code, messageKey: mcpAuthorisationMessageKey(code) }
}
