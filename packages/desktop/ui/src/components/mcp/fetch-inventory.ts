import { zGetMcpInventoryResponse } from "@ellmgate-ai/sdk/engine-zod"
import { engineApi, engineBaseUrl, engineReply, type EngineFetch, type EngineReply } from "@/utils/engine-sdk"
import { parseMcpInventory, unreachableMcpInventory, type McpInventory } from "./inventory"

export type McpFetch = EngineFetch

export type FetchMcpInventoryInput = {
  readonly baseUrl: string
  readonly fetch: McpFetch
  readonly signal?: AbortSignal
}

export async function fetchMcpInventory(input: FetchMcpInventoryInput): Promise<McpInventory> {
  if (!engineBaseUrl(input.baseUrl)) return unreachableMcpInventory()
  const api = engineApi(input)
  const reply = await engineReply(() => api.getMcpInventory({ signal: input.signal }))
  if (!reply || reply.status !== 200) return unreachableMcpInventory()
  const parsed = zGetMcpInventoryResponse.safeParse(reply.data)
  return parsed.success ? parseMcpInventory(parsed.data.data) : unreachableMcpInventory()
}

export function refusalCodeOf(reply: EngineReply): unknown {
  if (reply.errorCodeHeader) return reply.errorCodeHeader
  const error = reply.error
  if (error === null || typeof error !== "object" || !("error" in error)) return undefined
  const body = error.error
  return body !== null && typeof body === "object" && "code" in body ? body.code : undefined
}
