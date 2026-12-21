import { z } from "zod"
import { CLIENT_HEADER } from "./handshake.js"
import { REQUEST_ID_HEADER, uuidV7 } from "./request-id.js"

export const MAX_REPLY_BYTES = 64 * 1024

const CLIENT_HEADER_PATTERN = /^(tui|desktop|vscode|bot)\/[A-Za-z0-9.+-]{1,64}; api=[0-9]+; rev=[0-9]+$/

export const ClientHeaderValue = z.string().max(160).regex(CLIENT_HEADER_PATTERN)

export const EngineErrorBody = z.strictObject({
  code: z.string().regex(/^[a-z][a-z0-9_]*$/),
  message: z.string().min(1).max(2048),
  status: z.number().int().min(400).max(599),
  details: z.record(z.string(), z.unknown()).optional(),
  retryAfterSeconds: z.number().int().nonnegative().optional(),
  requestId: z.string().min(1).max(128).optional(),
})
export type EngineErrorBody = z.infer<typeof EngineErrorBody>

export const EngineErrorResponse = z.strictObject({ error: EngineErrorBody })
export type EngineErrorResponse = z.infer<typeof EngineErrorResponse>

export class EngineRequestRefused extends TypeError {
  override readonly name = "EngineRequestRefused"
}

export type EngineEndpoint = {
  readonly baseUrl: string
  readonly clientHeader: string
  readonly headers?: Readonly<Record<string, string>>
}

export type EngineHttpRequest = {
  readonly url: string
  readonly method: "GET" | "POST" | "DELETE"
  readonly headers: Readonly<Record<string, string>>
  readonly body?: string
}

export function parseEngineJson(text: string): unknown {
  if (text.length === 0 || text.length > MAX_REPLY_BYTES) return undefined
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

export function engineErrorOf(status: number, body: unknown): EngineErrorBody | null {
  const parsed = EngineErrorResponse.safeParse(body)
  if (!parsed.success || parsed.data.error.status !== status) return null
  return parsed.data.error
}

export function engineHttpRequest(
  endpoint: EngineEndpoint,
  request: {
    readonly method: EngineHttpRequest["method"]
    readonly path: string
    readonly query?: Readonly<Record<string, string>>
    readonly body?: unknown
  },
): EngineHttpRequest {
  const header = ClientHeaderValue.parse(endpoint.clientHeader)
  const search = request.query ? new URLSearchParams(request.query).toString() : ""
  const url = `${endpoint.baseUrl.replace(/\/+$/, "")}${request.path}${search ? `?${search}` : ""}`
  const base = {
    ...endpoint.headers,
    Accept: "application/json",
    [CLIENT_HEADER]: header,
    [REQUEST_ID_HEADER]: uuidV7(),
  }
  if (request.body === undefined) return { url, method: request.method, headers: base }
  return {
    url,
    method: request.method,
    headers: { ...base, "Content-Type": "application/json" },
    body: JSON.stringify(request.body),
  }
}
