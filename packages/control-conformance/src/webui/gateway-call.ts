import { randomUUID } from "node:crypto"
import { ERROR_CODE_HEADER } from "../runner/outcome"
import { type WebuiCaller, webuiRequestHeaders } from "./turn"

export type GatewayMethod = "GET" | "POST" | "PUT"

export type GatewayReply = {
  readonly status: number
  readonly body: unknown
  readonly errorCode: string | null
}

function parsed(text: string): unknown {
  if (text.length === 0) return null
  try {
    return JSON.parse(text)
  } catch {
    return text
  }
}

function bodyCode(body: unknown): string | null {
  if (body === null || typeof body !== "object" || !("error" in body)) return null
  const error = body.error
  if (error === null || typeof error !== "object" || !("code" in error)) return null
  return typeof error.code === "string" ? error.code : null
}

export function gatewayRouteUrl(gatewayUrl: string, path: string): string {
  if (!path.startsWith("/api/v1/")) throw new Error(`a gateway step may only call /api/v1/ routes, not ${path}`)
  const url = new URL(path, gatewayUrl)
  if (url.origin !== new URL(gatewayUrl).origin) throw new Error("a gateway step may only call the stack's gateway")
  return url.toString()
}

export function keyRouteUrl(gatewayUrl: string, path: string): string {
  if (!path.startsWith("/v1/") && !path.startsWith("/api/v1/"))
    throw new Error(`a gateway step with an integration key may only call /v1/ or /api/v1/ routes, not ${path}`)
  const url = new URL(path, gatewayUrl)
  if (url.origin !== new URL(gatewayUrl).origin) throw new Error("a gateway step may only call the stack's gateway")
  return url.toString()
}

async function replyOf(response: Response): Promise<GatewayReply> {
  const reply = parsed(await response.text())
  return {
    status: response.status,
    body: reply,
    errorCode: response.headers.get(ERROR_CODE_HEADER) ?? bodyCode(reply),
  }
}

export async function callGatewayWithKey(
  gatewayUrl: string,
  key: string,
  method: GatewayMethod,
  path: string,
  body: unknown,
): Promise<GatewayReply> {
  const url = keyRouteUrl(gatewayUrl, path)
  const response = await fetch(url, {
    method,
    headers: {
      Authorization: `Bearer ${key}`,
      "Content-Type": "application/json",
      ...(method === "GET" ? {} : { "Idempotency-Key": randomUUID() }),
    },
    body: method === "GET" || body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(30_000),
  })
  return replyOf(response)
}

export async function callGateway(
  caller: WebuiCaller,
  method: GatewayMethod,
  path: string,
  body: unknown,
): Promise<GatewayReply> {
  const url = gatewayRouteUrl(caller.gatewayUrl, path)
  const response = await fetch(url, {
    method,
    headers: webuiRequestHeaders(caller, method, url),
    body: method === "GET" || body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(30_000),
  })
  return replyOf(response)
}
