export const OAUTH_NO_STORE: Readonly<Record<string, string>> = { "Cache-Control": "no-store", Pragma: "no-cache" }

export const OAUTH_CLIENT_CHALLENGE = 'Basic realm="ellmgate"'

export type OAuthErrorOptions = { readonly retryAfterSeconds?: number }

function challengeHeaders(status: number, options: OAuthErrorOptions): Record<string, string> {
  const challenge: Record<string, string> = status === 401 ? { "WWW-Authenticate": OAUTH_CLIENT_CHALLENGE } : {}
  const retry: Record<string, string> =
    options.retryAfterSeconds === undefined ? {} : { "Retry-After": String(options.retryAfterSeconds) }
  return { ...OAUTH_NO_STORE, ...challenge, ...retry }
}

export function oauthErrorResponse(code: string, status = 400, options: OAuthErrorOptions = {}): Response {
  return Response.json({ error: code }, { status, headers: challengeHeaders(status, options) })
}
