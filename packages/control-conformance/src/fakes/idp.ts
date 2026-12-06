import { createHash, generateKeyPairSync, randomBytes, sign, type JsonWebKey, type KeyObject } from "node:crypto"
import { z } from "zod"
import { CONTROL_HEADER } from "../upstream/server"
import { hostAllowed, MISDIRECTED, readJson, tokenMatches } from "../upstream/guard"
import { FakeIdpScript } from "./schema"

export { FakeIdpScript }

export type FakeIdpOptions = {
  readonly port: number
  readonly controlToken: string
  readonly tls: { readonly cert: string; readonly key: string } | null
}

type PendingCode = {
  readonly user: string
  readonly clientId: string
  readonly redirectUri: string
  readonly challenge: string
  readonly nonce: string | null
  readonly scope: string
  readonly audience: string
  readonly expiresAt: number
}

type Grant = {
  readonly user: string
  readonly clientId: string
  readonly audience: string
  readonly scope: string
  readonly authTime: number
}

const CODE_LIFETIME_MS = 60_000
export const TOKEN_LIFETIME_SECONDS = 3600
const SIGNING_ALG = "RS256"

const AuthorizeQuery = z.strictObject({
  client_id: z.string().min(1).max(256),
  redirect_uri: z.url().max(2048),
  response_type: z.literal("code"),
  scope: z.string().min(1).max(512),
  state: z.string().max(512).optional(),
  nonce: z.string().max(512).optional(),
  code_challenge: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  code_challenge_method: z.literal("S256"),
  login_hint: FakeIdpScript.UserName,
  prompt: z.string().max(64).optional(),
  resource: z
    .string()
    .regex(/^[!-~]{1,256}$/)
    .optional(),
})

const CodeGrant = z.strictObject({
  grant_type: z.literal("authorization_code"),
  code: z.string().min(1).max(256),
  code_verifier: z.string().regex(/^[A-Za-z0-9._~-]{43,128}$/),
  client_id: z.string().min(1).max(256),
  redirect_uri: z.url().max(2048),
})

const RefreshGrant = z.strictObject({
  grant_type: z.literal("refresh_token"),
  refresh_token: z.string().min(1).max(256),
  client_id: z.string().min(1).max(256),
  scope: z.string().max(512).optional(),
})

const base64url = (value: Buffer | string): string =>
  (typeof value === "string" ? Buffer.from(value, "utf8") : value).toString("base64url")

export function pkceChallenge(verifier: string): string {
  return createHash("sha256").update(verifier).digest("base64url")
}

export type SigningKey = { readonly kid: string; readonly privateKey: KeyObject; readonly publicJwk: JsonWebKey }

export function newSigningKey(): SigningKey {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 })
  const kid = randomBytes(12).toString("base64url")
  return { kid, privateKey, publicJwk: { ...publicKey.export({ format: "jwk" }), kid, alg: SIGNING_ALG, use: "sig" } }
}

export function signJwt(key: SigningKey, claims: Readonly<Record<string, unknown>>): string {
  const header = base64url(JSON.stringify({ alg: SIGNING_ALG, typ: "JWT", kid: key.kid }))
  const payload = base64url(JSON.stringify(claims))
  const signature = sign("sha256", Buffer.from(`${header}.${payload}`), key.privateKey)
  return `${header}.${payload}.${base64url(signature)}`
}

export function tokenClaims(input: {
  readonly issuer: string
  readonly user: FakeIdpScript.User
  readonly clientId: string
  readonly audience?: string
  readonly authTime: number
  readonly nowSeconds: number
  readonly nonce: string | null
}): Record<string, unknown> {
  const { user } = input
  return {
    ...user.claims,
    iss: input.issuer,
    sub: user.sub,
    aud: input.audience ?? input.clientId,
    azp: input.clientId,
    iat: input.nowSeconds,
    nbf: input.nowSeconds,
    exp: input.nowSeconds + TOKEN_LIFETIME_SECONDS,
    jti: randomBytes(12).toString("base64url"),
    email: user.email,
    email_verified: true,
    ...(user.name === undefined ? {} : { name: user.name }),
    groups: [...user.groups],
    ...(user.omitAuthTime ? {} : { auth_time: input.authTime }),
    ...(input.nonce === null ? {} : { nonce: input.nonce }),
  }
}

export function discoveryDocument(issuer: string): Record<string, unknown> {
  return {
    issuer,
    authorization_endpoint: `${issuer}/authorize`,
    token_endpoint: `${issuer}/token`,
    jwks_uri: `${issuer}/jwks`,
    userinfo_endpoint: `${issuer}/userinfo`,
    response_types_supported: ["code"],
    subject_types_supported: ["public"],
    id_token_signing_alg_values_supported: [SIGNING_ALG],
    code_challenge_methods_supported: ["S256"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    token_endpoint_auth_methods_supported: ["none"],
    scopes_supported: ["openid", "profile", "email", "groups", "offline_access"],
    claims_supported: ["sub", "email", "name", "groups", "auth_time"],
  }
}

function oauthError(error: string, status = 400): Response {
  return Response.json({ error }, { status, headers: { "cache-control": "no-store" } })
}

async function formFields(request: Request): Promise<Record<string, string>> {
  const text = await request.text()
  return Object.fromEntries(new URLSearchParams(text))
}

export class FakeIdp {
  private script: FakeIdpScript.Script = { users: {} }
  private readonly key: SigningKey = newSigningKey()
  private readonly codes = new Map<string, PendingCode>()
  private readonly refreshes = new Map<string, Grant>()
  private readonly journal: FakeIdpScript.Issued[] = []
  private server: ReturnType<typeof Bun.serve> | null = null

  constructor(
    private readonly options: FakeIdpOptions,
    private readonly now: () => number = Date.now,
  ) {}

  get issuer(): string {
    return `${this.options.tls === null ? "http" : "https"}://127.0.0.1:${this.port}`
  }

  private get tokenIssuer(): string {
    return `${this.issuer}${this.script.issuerPath ?? ""}`
  }

  private route(pathname: string): { readonly path: string; readonly issuer: string } {
    const scoped = this.script.issuerPath
    if (scoped !== undefined && pathname.startsWith(`${scoped}/`))
      return { path: pathname.slice(scoped.length), issuer: this.tokenIssuer }
    return { path: pathname, issuer: this.issuer }
  }

  get port(): number {
    if (this.server === null) throw new Error("the fake identity provider is not running")
    return this.server.port ?? this.options.port
  }

  start(): void {
    this.server = Bun.serve({
      hostname: "127.0.0.1",
      port: this.options.port,
      ...(this.options.tls === null
        ? {}
        : { tls: { cert: Bun.file(this.options.tls.cert), key: Bun.file(this.options.tls.key) } }),
      fetch: (request) => this.handle(request),
    })
  }

  stop(): void {
    this.server?.stop(true)
    this.server = null
  }

  async handle(request: Request): Promise<Response> {
    if (!hostAllowed(request, this.port)) return MISDIRECTED()
    const url = new URL(request.url)
    if (url.pathname.startsWith("/__control/")) return this.control(request, url.pathname)
    const { path, issuer } = this.route(url.pathname)
    if (path === "/.well-known/openid-configuration" && request.method === "GET")
      return Response.json(discoveryDocument(issuer))
    if (path === "/jwks" && request.method === "GET") return Response.json({ keys: [this.key.publicJwk] })
    if (path === "/authorize" && request.method === "GET") return this.authorize(url)
    if (path === "/token" && request.method === "POST") return this.token(request)
    return Response.json({ error: "not_found" }, { status: 404 })
  }

  private async control(request: Request, path: string): Promise<Response> {
    if (!tokenMatches(request.headers.get(CONTROL_HEADER), this.options.controlToken))
      return Response.json({ error: "unauthorised" }, { status: 401 })
    if (path === "/__control/reset" && request.method === "POST") {
      this.script = { users: {} }
      this.codes.clear()
      this.refreshes.clear()
      this.journal.splice(0)
      return new Response(null, { status: 204 })
    }
    if (path === "/__control/script" && request.method === "POST") {
      const parsed = FakeIdpScript.Script.safeParse(await readJson(request))
      if (!parsed.success) return Response.json({ error: "invalid script" }, { status: 400 })
      this.script = parsed.data
      return new Response(null, { status: 204 })
    }
    if (path === "/__control/journal" && request.method === "GET")
      return Response.json({ entries: this.journal.map((entry) => ({ ...entry })) })
    return Response.json({ error: "not_found" }, { status: 404 })
  }

  private authorize(url: URL): Response {
    const parsed = AuthorizeQuery.safeParse(Object.fromEntries(url.searchParams))
    if (!parsed.success) return oauthError("invalid_request")
    const query = parsed.data
    if (this.script.users[query.login_hint] === undefined) return oauthError("access_denied", 403)
    const code = randomBytes(24).toString("base64url")
    this.codes.set(code, {
      user: query.login_hint,
      clientId: query.client_id,
      redirectUri: query.redirect_uri,
      challenge: query.code_challenge,
      nonce: query.nonce ?? null,
      scope: query.scope,
      audience: query.resource ?? query.client_id,
      expiresAt: this.now() + CODE_LIFETIME_MS,
    })
    const target = new URL(query.redirect_uri)
    target.searchParams.set("code", code)
    if (query.state !== undefined) target.searchParams.set("state", query.state)
    return new Response(null, { status: 302, headers: { location: target.toString(), "cache-control": "no-store" } })
  }

  private async token(request: Request): Promise<Response> {
    const fields = await formFields(request)
    if (fields.grant_type === "refresh_token") return this.refresh(fields)
    const parsed = CodeGrant.safeParse(fields)
    if (!parsed.success) return oauthError("invalid_request")
    const grant = parsed.data
    const pending = this.codes.get(grant.code)
    this.codes.delete(grant.code)
    if (
      pending === undefined ||
      pending.expiresAt < this.now() ||
      pending.clientId !== grant.client_id ||
      pending.redirectUri !== grant.redirect_uri ||
      pkceChallenge(grant.code_verifier) !== pending.challenge
    )
      return oauthError("invalid_grant")
    return this.issue(
      {
        user: pending.user,
        clientId: pending.clientId,
        audience: pending.audience,
        scope: pending.scope,
        authTime: this.nowSeconds(),
      },
      pending.nonce,
      "authorization_code",
    )
  }

  private refresh(fields: Record<string, string>): Response {
    const parsed = RefreshGrant.safeParse(fields)
    if (!parsed.success) return oauthError("invalid_request")
    const held = this.refreshes.get(parsed.data.refresh_token)
    this.refreshes.delete(parsed.data.refresh_token)
    if (held === undefined || held.clientId !== parsed.data.client_id) return oauthError("invalid_grant")
    return this.issue(held, null, "refresh_token")
  }

  private nowSeconds(): number {
    return Math.floor(this.now() / 1000)
  }

  private issue(grant: Grant, nonce: string | null, kind: FakeIdpScript.Issued["grant"]): Response {
    const user = this.script.users[grant.user]
    if (user === undefined) return oauthError("invalid_grant")
    const claims = tokenClaims({
      issuer: this.tokenIssuer,
      user,
      clientId: grant.clientId,
      audience: grant.audience,
      authTime: grant.authTime,
      nowSeconds: this.nowSeconds(),
      nonce,
    })
    const refreshToken = randomBytes(24).toString("base64url")
    this.refreshes.set(refreshToken, grant)
    this.journal.push({ user: grant.user, clientId: grant.clientId, authTime: !user.omitAuthTime, grant: kind })
    const token = signJwt(this.key, claims)
    return Response.json(
      {
        access_token: token,
        id_token: token,
        refresh_token: refreshToken,
        token_type: "Bearer",
        expires_in: TOKEN_LIFETIME_SECONDS,
        scope: grant.scope,
      },
      { headers: { "cache-control": "no-store" } },
    )
  }
}
