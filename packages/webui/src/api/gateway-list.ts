import type { z } from "zod"
import { listOf } from "@vindcom/platform-core/gateway-api/envelope"
import { ERROR_CODE_HEADER, errorCodeOf, readErrorResponse } from "@vindcom/platform-core/http/error-body"

const LIST_TIMEOUT_MS = 60_000

export class GatewayListError extends Error {
  readonly status: number
  readonly code: string | null

  constructor(label: string, status: number, code: string | null) {
    super(code === null ? `${label} failed: ${status}` : `${label} failed: ${status} ${code}`)
    this.name = "GatewayListError"
    this.status = status
    this.code = code
  }
}

async function refusalCode(response: Response): Promise<string | null> {
  const fromHeader = errorCodeOf(null, response.headers.get(ERROR_CODE_HEADER))
  if (fromHeader !== null) return fromHeader
  return (await readErrorResponse(response))?.error.code ?? null
}

export async function fetchGatewayList<S extends z.ZodType>(
  gatewayUrl: string,
  fetchImpl: typeof fetch,
  path: string,
  item: S,
  label: string,
): Promise<z.output<S>[]> {
  const base = gatewayUrl.replace(/\/+$/, "")
  const response = await fetchImpl(`${base}${path}`, {
    method: "GET",
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(LIST_TIMEOUT_MS),
  })
  if (!response.ok) throw new GatewayListError(label, response.status, await refusalCode(response))
  const body: unknown = await response.json().catch(() => undefined)
  const parsed = listOf(item).safeParse(body)
  if (!parsed.success) throw new GatewayListError(label, response.status, "invalid_response")
  return parsed.data.data
}
