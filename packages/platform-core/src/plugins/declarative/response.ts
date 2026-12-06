import type { ResponseMapping } from "./schema"
import { renderString, type TemplateContext } from "./template"

export interface UpstreamResponse {
  status: number
  headers: Record<string, string>
  body: unknown
}

const DEFAULT_ERROR_BODY_LIMIT = 500

export function mapResponse(
  mapping: ResponseMapping | undefined,
  response: UpstreamResponse,
  context: TemplateContext,
): string {
  const ok = response.status >= 200 && response.status < 300
  const responseContext: TemplateContext = {
    ...context,
    response: { status: response.status, headers: response.headers, body: response.body },
  }

  if (ok) {
    if (mapping?.whenOk) return renderString(mapping.whenOk, responseContext, "text")
    return defaultOk(response)
  }
  if (mapping?.whenError) return renderString(mapping.whenError, responseContext, "text")
  return defaultError(response)
}

function defaultOk(response: UpstreamResponse): string {
  if (typeof response.body === "string") return response.body
  return JSON.stringify(response.body)
}

function defaultError(response: UpstreamResponse): string {
  const body = typeof response.body === "string" ? response.body : JSON.stringify(response.body)
  const snippet = body.length > DEFAULT_ERROR_BODY_LIMIT ? `${body.slice(0, DEFAULT_ERROR_BODY_LIMIT)}...` : body
  return `Request failed with status ${response.status}: ${snippet}`
}
