import { createHash, randomBytes } from "node:crypto"
import { z } from "zod"
import { type SourceAddress, sourcedFetch } from "../stack/loopback-http"
import { SIGN_IN_LIMIT_DEPS, type SignInLimitDeps, withinSignInLimit } from "../stack/sign-in-limit"

export const WEBUI_CLIENT_ID = "ellmgate-webui"
export const WEBUI_SCOPE = "openid profile email groups"

const ChallengeReply = z.object({ authorization_code: z.string().min(1) }).passthrough()
const TokenReply = z
  .object({
    access_token: z.string().min(1),
    refresh_token: z.string().min(1).optional(),
    expires_in: z.number().int().positive().optional(),
  })
  .passthrough()

export type IssuedTokens = {
  readonly accessToken: string
  readonly refreshToken: string | null
  readonly expiresInSeconds: number | null
}

export type ClientRef = { readonly clientId: string; readonly scope: string }

function issued(reply: z.infer<typeof TokenReply>): IssuedTokens {
  return {
    accessToken: reply.access_token,
    refreshToken: reply.refresh_token ?? null,
    expiresInSeconds: reply.expires_in ?? null,
  }
}

export type Pkce = { readonly verifier: string; readonly challenge: string }

export function pkce(): Pkce {
  const verifier = randomBytes(32).toString("base64url")
  return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") }
}

export async function postForm(
  url: string,
  fields: Readonly<Record<string, string>>,
  source: SourceAddress = null,
): Promise<{ status: number; body: unknown; retryAfter: string | null }> {
  const response = await sourcedFetch(
    url,
    {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      body: new URLSearchParams(fields).toString(),
      signal: AbortSignal.timeout(30_000),
    },
    source,
  )
  const text = await response.text()
  const retryAfter = response.headers.get("retry-after")
  try {
    return { status: response.status, body: JSON.parse(text), retryAfter }
  } catch {
    return { status: response.status, body: null, retryAfter }
  }
}

export const ENGINE_CLIENT_ID = "ellmgate-tui"

export const ENGINE_SCOPE = "openid"

export function signInAsWebui(
  consoleUrl: string,
  email: string,
  password: string,
  source: SourceAddress = null,
): Promise<string> {
  return signInAs(consoleUrl, { clientId: WEBUI_CLIENT_ID, scope: WEBUI_SCOPE }, email, password, source)
}

export async function signInAs(
  consoleUrl: string,
  client: ClientRef,
  email: string,
  password: string,
  source: SourceAddress = null,
): Promise<string> {
  return (await signInTokens(consoleUrl, client, email, password, source)).accessToken
}

export async function signInTokens(
  consoleUrl: string,
  client: ClientRef,
  email: string,
  password: string,
  source: SourceAddress = null,
  limit: SignInLimitDeps = SIGN_IN_LIMIT_DEPS,
): Promise<IssuedTokens> {
  const clientId = client.clientId
  const codes = pkce()
  const challenge = await withinSignInLimit(
    `the ${clientId} sign-in of ${email}`,
    () =>
      postForm(
        `${consoleUrl}/api/oidc/authorize-challenge`,
        {
          client_id: clientId,
          response_type: "code",
          scope: client.scope,
          code_challenge: codes.challenge,
          code_challenge_method: "S256",
          username: email,
          password,
        },
        source,
      ),
    limit,
  )
  const code = ChallengeReply.safeParse(challenge.body)
  if (!code.success) throw new Error(`the ${clientId} sign-in challenge answered ${challenge.status}`)
  const token = await postForm(
    `${consoleUrl}/api/oidc/token`,
    {
      grant_type: "authorization_code",
      client_id: clientId,
      code: code.data.authorization_code,
      code_verifier: codes.verifier,
    },
    source,
  )
  const parsed = TokenReply.safeParse(token.body)
  if (!parsed.success) throw new Error(`the ${clientId} token request answered ${token.status}`)
  return issued(parsed.data)
}

export async function refreshTokens(
  consoleUrl: string,
  client: ClientRef,
  refreshToken: string,
  source: SourceAddress = null,
): Promise<IssuedTokens | null> {
  const token = await postForm(
    `${consoleUrl}/api/oidc/token`,
    { grant_type: "refresh_token", client_id: client.clientId, refresh_token: refreshToken },
    source,
  )
  const parsed = TokenReply.safeParse(token.body)
  return token.status === 200 && parsed.success ? issued(parsed.data) : null
}
