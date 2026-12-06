import { ERROR_CODE_HEADER, errorBody, errorHeaders, parseErrorText } from "@vindcom/platform-core/http/error-body"

const HOUSE_PREFIXES: readonly string[] = ["/api/", "/internal/"]
const MAX_REWRITE_BYTES = 64 * 1024

const SPECIFICATION_PREFIXES: readonly string[] = [
  "/api/oidc/token",
  "/api/oidc/authorize-challenge",
  "/api/oidc/webui/token",
  "/api/oidc/revoke",
]

export function usesHouseErrors(pathname: string): boolean {
  return (
    HOUSE_PREFIXES.some((prefix) => pathname.startsWith(prefix)) &&
    !SPECIFICATION_PREFIXES.some((prefix) => pathname === prefix || pathname.startsWith(prefix))
  )
}

function isErrorStatus(status: number): boolean {
  return status >= 400 && status <= 599
}

function envelopeResponse(status: number, headers: Headers, body: ReturnType<typeof errorBody>): Response {
  const merged = errorHeaders(body, headers)
  merged.delete("content-length")
  return new Response(JSON.stringify({ error: body }), { status, headers: merged })
}

async function readBounded(response: Response): Promise<string | null> {
  const declared = Number(response.headers.get("content-length") ?? "0")
  if (declared > MAX_REWRITE_BYTES) return null
  const text = await response.text().catch(() => "")
  return text.length > MAX_REWRITE_BYTES ? null : text
}

export const HOUSE_CHALLENGE = 'Bearer realm="ellmgate"'
export const REFUSED_TOKEN_CHALLENGE = 'Bearer realm="ellmgate", error="invalid_token"'
export const DEFAULT_RETRY_AFTER_SECONDS = 5

function missingHeaders(status: number, headers: Headers, presentedToken: boolean): Array<[string, string]> {
  const challenge: Array<[string, string]> =
    status === 401 && !headers.has("www-authenticate")
      ? [["www-authenticate", presentedToken ? REFUSED_TOKEN_CHALLENGE : HOUSE_CHALLENGE]]
      : []
  const waits = (status === 429 || status === 503) && !headers.has("retry-after")
  return waits ? [...challenge, ["retry-after", String(DEFAULT_RETRY_AFTER_SECONDS)]] : challenge
}

function withRequiredHeaders(response: Response, presentedToken: boolean): Response {
  const missing = missingHeaders(response.status, response.headers, presentedToken)
  if (missing.length === 0) return response
  const headers = new Headers([...response.headers.entries(), ...missing])
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers })
}

async function enveloped(response: Response, requestId: string | undefined): Promise<Response> {
  const headers = new Headers(response.headers)
  if (response.headers.has(ERROR_CODE_HEADER)) {
    if (!requestId) return response
    const text = await readBounded(response.clone())
    const envelope = text === null ? null : parseErrorText(text)
    if (!envelope || envelope.error.requestId) return response
    return envelopeResponse(response.status, headers, { ...envelope.error, requestId })
  }
  await response.body?.cancel().catch(() => undefined)
  return envelopeResponse(response.status, headers, errorBody({ status: response.status, requestId }))
}

export async function houseErrorResponse(
  pathname: string,
  response: Response,
  requestId: string | undefined,
  presentedToken = false,
): Promise<Response> {
  if (!isErrorStatus(response.status) || !usesHouseErrors(pathname)) return response
  return withRequiredHeaders(await enveloped(response, requestId), presentedToken)
}
