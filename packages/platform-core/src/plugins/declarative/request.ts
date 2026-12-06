import type { AuthBlock, HttpRequest } from "./schema"
import { renderString, renderJson, type TemplateContext } from "./template"

export interface RenderedRequest {
  method: string
  url: string
  headers: Record<string, string>
  body?: string
}

export function makeContext(input: {
  input?: Record<string, unknown>
  config?: Record<string, unknown>
  secrets?: Record<string, unknown>
  steps?: Record<string, unknown>
}): TemplateContext {
  return {
    input: input.input ?? {},
    config: input.config ?? {},
    secrets: input.secrets ?? {},
    steps: input.steps ?? {},
  }
}

export function buildRequest(request: HttpRequest, context: TemplateContext, pluginAuth?: AuthBlock): RenderedRequest {
  const url = buildUrl(request, context)
  const headers = buildHeaders(request, context)
  applyAuth(request.auth ?? pluginAuth, headers, url, context)

  const rendered: RenderedRequest = {
    method: request.method,
    url: headers.__url__ ?? url,
    headers: stripInternal(headers),
  }
  if (request.body !== undefined && request.method !== "GET") {
    rendered.body = JSON.stringify(renderJson(request.body, context))
    if (!hasHeader(rendered.headers, "content-type")) {
      rendered.headers["Content-Type"] = "application/json"
    }
  }
  return rendered
}

function buildUrl(request: HttpRequest, context: TemplateContext): string {
  let url = renderString(request.url, context, "url")
  const query = request.query
  if (query && Object.keys(query).length > 0) {
    const params: string[] = []
    for (const [key, template] of Object.entries(query)) {
      const value = renderString(template, context, "url")
      params.push(`${encodeURIComponent(key)}=${value}`)
    }
    url += (url.includes("?") ? "&" : "?") + params.join("&")
  }
  return url
}

function buildHeaders(request: HttpRequest, context: TemplateContext): Record<string, string> {
  const headers: Record<string, string> = {}
  for (const [key, template] of Object.entries(request.headers ?? {})) {
    headers[key] = renderString(template, context, "header")
  }
  return headers
}

function applyAuth(
  auth: AuthBlock | undefined,
  headers: Record<string, string>,
  url: string,
  context: TemplateContext,
): void {
  if (!auth) return
  if (auth.scheme === "bearer") {
    headers["Authorization"] = `Bearer ${renderString(auth.token, context, "header")}`
    return
  }
  if (auth.scheme === "basic") {
    const user = renderString(auth.username, context, "header")
    const pass = renderString(auth.password, context, "header")
    headers["Authorization"] = `Basic ${base64(`${user}:${pass}`)}`
    return
  }
  const value = renderString(auth.value, context, auth.in === "query" ? "url" : "header")
  if (auth.in === "header") {
    headers[auth.name] = value
  } else {
    headers.__url__ = url + (url.includes("?") ? "&" : "?") + `${encodeURIComponent(auth.name)}=${value}`
  }
}

function base64(value: string): string {
  if (typeof btoa === "function") return btoa(value)
  return Buffer.from(value, "utf-8").toString("base64")
}

function hasHeader(headers: Record<string, string>, name: string): boolean {
  return Object.keys(headers).some((key) => key.toLowerCase() === name.toLowerCase())
}

function stripInternal(headers: Record<string, string>): Record<string, string> {
  const { __url__: _ignored, ...rest } = headers
  return rest
}
