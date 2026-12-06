export const SECURITY_HEADERS: Readonly<Record<string, string>> = {
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "X-XSS-Protection": "0",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
  "X-Robots-Tag": "noindex, nofollow",
}

export const HSTS_HEADER = "max-age=63072000; includeSubDomains; preload"

const REQUEST_ID_HEADER = "x-request-id"

export interface BaselineOptions {
  readonly requestId: string | undefined
  readonly hsts: boolean
}

function isErrorStatus(status: number): boolean {
  return status >= 400 && status <= 599
}

function baselineHeaders(source: Headers, status: number, options: BaselineOptions): Headers {
  const headers = new Headers(source)
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
    if (!headers.has(name)) headers.set(name, value)
  }
  if (options.hsts && !headers.has("Strict-Transport-Security")) headers.set("Strict-Transport-Security", HSTS_HEADER)
  if (options.requestId && !headers.has(REQUEST_ID_HEADER)) headers.set(REQUEST_ID_HEADER, options.requestId)
  if (isErrorStatus(status)) headers.set("Cache-Control", "no-store")
  return headers
}

export function withBaselineHeaders(response: Response, options: BaselineOptions): Response {
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers: baselineHeaders(response.headers, response.status, options),
  })
}
