import z from "zod"
import { readCappedText } from "../http/capped-body"
import { generateCodeChallenge, generateCodeVerifier } from "../security/pkce"
import { AuthMode } from "./auth-mode"
import { AuthorizationChallenge } from "./authorization-challenge"
import { CommunityToken } from "./community-token"

export namespace AppSignIn {
  const MAX_DISCOVERY_BYTES = 64 * 1024
  const REQUEST_TIMEOUT_MS = 15_000
  const VERIFIER_ENTROPY_BYTES = 64
  const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(["localhost", "127.0.0.1", "[::1]"])

  export const MESSAGES = {
    insecure: "The sign-in server must use HTTPS.",
    unavailable: "The sign-in server could not be reached.",
    invalid: "The sign-in server's reply is not valid.",
    notAvailable: "Signing in with a password is not available on this server.",
  } as const

  export class Refused extends Error {}

  export type Options = {
    readonly allowLoopbackHttp: boolean
    readonly fetchFn?: typeof fetch
  }

  const Discovery = z.object({
    issuer: z.string().min(1).max(2048),
    token_endpoint: z.string().min(1).max(2048),
    authorization_challenge_endpoint: z.string().min(1).max(2048),
    revocation_endpoint: z.string().min(1).max(2048).optional(),
  })

  export type Endpoints = {
    readonly issuer: string
    readonly tokenEndpoint: string
    readonly challengeEndpoint: string
    readonly revocationEndpoint?: string
  }

  export type Attempt = {
    readonly endpoints: Endpoints
    readonly clientId: string
    readonly scope: string
    readonly options: Options
  }

  export type Result =
    | { readonly kind: "signed_in"; readonly tokens: CommunityToken.TokenSet }
    | Exclude<AuthorizationChallenge.Outcome, { readonly kind: "code" }>

  export function urlAllowed(url: URL, allowLoopbackHttp: boolean): boolean {
    if (url.username || url.password) return false
    if (url.protocol === "https:") return true
    return allowLoopbackHttp && url.protocol === "http:" && LOOPBACK_HOSTS.has(url.hostname)
  }

  function sameOrigin(endpoint: string, issuer: URL, allowLoopbackHttp: boolean): boolean {
    if (!URL.canParse(endpoint)) return false
    const url = new URL(endpoint)
    return url.origin === issuer.origin && urlAllowed(url, allowLoopbackHttp)
  }

  function fetcher(options: Options): typeof fetch {
    return options.fetchFn ?? globalThis.fetch.bind(globalThis)
  }

  function parseJson(text: string | null): unknown {
    if (text === null) return undefined
    try {
      return JSON.parse(text)
    } catch {
      return undefined
    }
  }

  export async function discover(issuer: string, options: Options): Promise<Endpoints> {
    const trimmed = issuer.replace(/\/+$/, "")
    if (!URL.canParse(trimmed)) throw new Refused(MESSAGES.insecure)
    const issuerUrl = new URL(trimmed)
    if (!urlAllowed(issuerUrl, options.allowLoopbackHttp)) throw new Refused(MESSAGES.insecure)
    const response = await fetcher(options)(`${trimmed}${AuthMode.OPENID_CONFIGURATION}`, {
      redirect: "error",
      credentials: "omit",
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    }).catch(() => {
      throw new Refused(MESSAGES.unavailable)
    })
    if (!response.ok) throw new Refused(MESSAGES.unavailable)
    const parsed = Discovery.safeParse(parseJson(await readCappedText(response, MAX_DISCOVERY_BYTES)))
    if (!parsed.success || parsed.data.issuer.replace(/\/+$/, "") !== trimmed) throw new Refused(MESSAGES.invalid)
    const endpoints = [parsed.data.token_endpoint, parsed.data.authorization_challenge_endpoint]
    if (!endpoints.every((endpoint) => sameOrigin(endpoint, issuerUrl, options.allowLoopbackHttp))) {
      throw new Refused(MESSAGES.invalid)
    }
    const revocation = parsed.data.revocation_endpoint
    const revocationAllowed = revocation !== undefined && sameOrigin(revocation, issuerUrl, options.allowLoopbackHttp)
    return {
      issuer: trimmed,
      tokenEndpoint: parsed.data.token_endpoint,
      challengeEndpoint: parsed.data.authorization_challenge_endpoint,
      ...(revocationAllowed ? { revocationEndpoint: revocation } : {}),
    }
  }

  async function postForm(attempt: Attempt, endpoint: string, body: URLSearchParams): Promise<Response> {
    return fetcher(attempt.options)(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      body: body.toString(),
      redirect: "error",
      credentials: "omit",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    }).catch(() => {
      throw new Refused(MESSAGES.unavailable)
    })
  }

  async function challenge(
    attempt: Attempt,
    step: AuthorizationChallenge.Step,
    codeChallenge: string,
  ): Promise<AuthorizationChallenge.Outcome> {
    const body = AuthorizationChallenge.form({
      clientId: attempt.clientId,
      scope: attempt.scope,
      codeChallenge,
      step,
    })
    const response = await postForm(attempt, attempt.endpoints.challengeEndpoint, body)
    const text = await readCappedText(response, AuthorizationChallenge.MAX_REPLY_BYTES).catch(() => null)
    return AuthorizationChallenge.classify(response.status, text, response.headers.get("retry-after"))
  }

  const TokenReply = z.object({
    access_token: z.string().min(1),
    token_type: z.string().refine((type) => type.toLowerCase() === "bearer"),
    refresh_token: z.string().optional(),
    id_token: z.string().optional(),
    expires_in: z.number().int().positive().default(CommunityToken.DEFAULT_EXPIRES_IN_SECONDS),
    scope: z.string().optional(),
  })

  async function exchange(attempt: Attempt, code: string, codeVerifier: string): Promise<CommunityToken.TokenSet> {
    const body = new URLSearchParams({
      grant_type: "authorization_code",
      client_id: attempt.clientId,
      code,
      code_verifier: codeVerifier,
    })
    const response = await postForm(attempt, attempt.endpoints.tokenEndpoint, body)
    const text = await readCappedText(response, AuthorizationChallenge.MAX_REPLY_BYTES).catch(() => null)
    const parsed = TokenReply.safeParse(parseJson(text))
    if (!response.ok || !parsed.success) throw new Refused(MESSAGES.invalid)
    return {
      accessToken: parsed.data.access_token,
      refreshToken: parsed.data.refresh_token ?? "",
      idToken: parsed.data.id_token,
      expiresAt: Math.floor(Date.now() / 1000) + parsed.data.expires_in,
      scope: parsed.data.scope,
    }
  }

  export async function submit(attempt: Attempt, step: AuthorizationChallenge.Step): Promise<Result> {
    const codeVerifier = generateCodeVerifier(VERIFIER_ENTROPY_BYTES)
    const outcome = await challenge(attempt, step, await generateCodeChallenge(codeVerifier))
    if (outcome.kind !== "code") return outcome
    return { kind: "signed_in", tokens: await exchange(attempt, outcome.authorizationCode, codeVerifier) }
  }

  export function message(result: Exclude<Result, { readonly kind: "signed_in" }>): string {
    switch (result.kind) {
      case "invalid_credentials":
        return "Invalid credentials."
      case "temporary_password_expired":
        return "Your temporary password has expired. Ask an administrator for a new one."
      case "password_change_required":
        return "Choose a new password to finish signing in."
      case "invalid_new_password":
        return result.message
      case "session_expired":
        return "The sign-in took too long. Sign in again."
      case "rate_limited":
        return `Too many attempts. Try again in ${result.retryAfterSeconds} seconds.`
      case "not_available":
        return MESSAGES.notAvailable
      case "refused":
        return "The sign-in server refused this app."
    }
  }
}
