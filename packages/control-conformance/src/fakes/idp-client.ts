import { createHash, randomBytes } from "node:crypto"
import { z } from "zod"

export const IDP_REDIRECT_URI = "http://127.0.0.1:19284/callback"

const TokenReply = z.object({
  access_token: z.string().min(1),
  id_token: z.string().min(1),
  refresh_token: z.string().min(1),
  expires_in: z.number().int().positive(),
})

export type IdpTokens = {
  readonly accessToken: string
  readonly idToken: string
  readonly refreshToken: string
  readonly expiresInSeconds: number
}

export type IdpSignIn = {
  readonly issuer: string
  readonly user: string
  readonly clientId: string
  readonly scope?: string
  readonly audience?: string
  readonly caFile?: string | null
}

function trusted(caFile: string | null | undefined): { readonly tls?: { readonly ca: ReturnType<typeof Bun.file> } } {
  return caFile === null || caFile === undefined ? {} : { tls: { ca: Bun.file(caFile) } }
}

export async function signInThroughIdp(input: IdpSignIn): Promise<IdpTokens> {
  const verifier = randomBytes(32).toString("base64url")
  const challenge = createHash("sha256").update(verifier).digest("base64url")
  const authorize = new URL(`${input.issuer}/authorize`)
  const query: Record<string, string> = {
    client_id: input.clientId,
    redirect_uri: IDP_REDIRECT_URI,
    response_type: "code",
    scope: input.scope ?? "openid profile email groups",
    state: randomBytes(12).toString("base64url"),
    code_challenge: challenge,
    code_challenge_method: "S256",
    login_hint: input.user,
    ...(input.audience === undefined ? {} : { resource: input.audience }),
  }
  for (const [name, value] of Object.entries(query)) authorize.searchParams.set(name, value)
  const redirected = await fetch(authorize, {
    redirect: "manual",
    signal: AbortSignal.timeout(10_000),
    ...trusted(input.caFile),
  })
  const location = redirected.headers.get("location")
  if (redirected.status !== 302 || location === null)
    throw new Error(`the fake identity provider refused to sign ${input.user} in (${redirected.status})`)
  const code = new URL(location).searchParams.get("code")
  if (code === null) throw new Error("the fake identity provider redirected without a code")
  const exchanged = await fetch(`${input.issuer}/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code,
      code_verifier: verifier,
      client_id: input.clientId,
      redirect_uri: IDP_REDIRECT_URI,
    }).toString(),
    signal: AbortSignal.timeout(10_000),
    ...trusted(input.caFile),
  })
  const parsed = TokenReply.safeParse(await exchanged.json().catch(() => null))
  if (exchanged.status !== 200 || !parsed.success)
    throw new Error(`the fake identity provider token exchange answered ${exchanged.status}`)
  return {
    accessToken: parsed.data.access_token,
    idToken: parsed.data.id_token,
    refreshToken: parsed.data.refresh_token,
    expiresInSeconds: parsed.data.expires_in,
  }
}
