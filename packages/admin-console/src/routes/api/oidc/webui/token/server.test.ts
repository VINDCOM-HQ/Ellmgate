import { describe, it, expect, beforeEach, afterAll, mock } from "bun:test"

class OidcLoginError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message)
  }
}

let editionPresent = true
let upstream: "ok" | "rejected" | "unavailable" | "unreachable" = "ok"
let calls: Array<{ kind: string; input: Record<string, unknown> }> = []
let webuiEnv: Record<string, string | undefined> | null = {
  SSO_PROVIDER: "google",
  SSO_CLIENT_ID: "webui-web-client",
  SSO_CLIENT_SECRET: "webui-secret",
}

class EnterpriseEditionRequired extends Error {}

const actualLoader = await import("#lib/server/enterprise-loader.ts")
mock.module("#lib/server/enterprise-loader.ts", () => ({
  ...actualLoader,
  loadEnterpriseOidcLogin: async () => {
    if (!editionPresent) throw new EnterpriseEditionRequired("enterprise")
    const answer = async (kind: string, input: Record<string, unknown>) => {
      calls.push({ kind, input })
      if (upstream === "rejected") throw new OidcLoginError(400, "Token exchange failed")
      if (upstream === "unavailable") throw new OidcLoginError(502, "The identity provider is unavailable")
      if (upstream === "unreachable") throw new TypeError("fetch failed")
      return { access_token: "idp-access", id_token: "idp-id", refresh_token: "idp-refresh", expires_in: 3600 }
    }
    return {
      OidcLoginError,
      exchangeSpaCode: (input: Record<string, unknown>) => answer("code", input),
      refreshSpaTokens: (input: Record<string, unknown>) => answer("refresh", input),
    }
  },
}))
mock.module("#lib/server/enterprise/errors.ts", () => ({
  isEnterpriseEditionRequired: (error: unknown) => error instanceof EnterpriseEditionRequired,
}))
mock.module("#lib/server/identity-provider-store.ts", () => ({
  IdentityProviderStore: { webuiSsoEnv: () => webuiEnv },
}))

import * as actualEnv from "#runtime-env"
mock.module("#runtime-env", () => ({ ...actualEnv, env: () => ({ ADMIN_CONSOLE_URL: "https://console.test" }) }))

const { POST } = await import("./+server")

afterAll(() => {
  mock.restore()
})

const ORIGIN = "https://console.test"
const VERIFIER = "v".repeat(43)

function request(fields: Record<string, string>, origin: string | null = ORIGIN, json = false): Request {
  const headers: Record<string, string> = {
    "Content-Type": json ? "application/json" : "application/x-www-form-urlencoded",
  }
  if (origin) headers.Origin = origin
  return new Request("https://console.test/api/oidc/webui/token", {
    method: "POST",
    headers,
    body: json ? JSON.stringify(fields) : new URLSearchParams(fields).toString(),
  })
}

async function invoke(req: Request): Promise<Response> {
  return (POST as unknown as (args: { request: Request }) => Promise<Response>)({ request: req })
}

const codeGrant = {
  grant_type: "authorization_code",
  code: "code-1",
  code_verifier: VERIFIER,
  redirect_uri: `${ORIGIN}/auth/callback`,
}

describe("POST /api/oidc/webui/token", () => {
  beforeEach(() => {
    editionPresent = true
    upstream = "ok"
    calls = []
    webuiEnv = { SSO_PROVIDER: "google", SSO_CLIENT_ID: "webui-web-client", SSO_CLIENT_SECRET: "webui-secret" }
  })

  it("exchanges and refreshes as the WebUI's own client, never the console's", async () => {
    await invoke(request(codeGrant))
    await invoke(request({ grant_type: "refresh_token", refresh_token: "r-1" }))
    for (const call of calls) {
      expect(call.input.env).toEqual({
        SSO_PROVIDER: "google",
        SSO_CLIENT_ID: "webui-web-client",
        SSO_CLIENT_SECRET: "webui-secret",
      })
    }
    expect(calls).toHaveLength(2)
  })

  it("answers 503 temporarily_unavailable with Retry-After while no WebUI client is configured", async () => {
    webuiEnv = null
    const res = await invoke(request(codeGrant))
    expect(res.status).toBe(503)
    expect(res.headers.get("retry-after")).toBe("300")
    expect(await res.json()).toEqual({ error: "temporarily_unavailable" })
    expect(calls).toEqual([])
  })

  it("exchanges a WebUI authorization code through the identity provider", async () => {
    const res = await invoke(request(codeGrant))
    expect(res.status).toBe(200)
    expect(res.headers.get("cache-control")).toBe("no-store")
    expect(await res.json()).toEqual({
      access_token: "idp-access",
      token_type: "Bearer",
      expires_in: 3600,
      id_token: "idp-id",
      refresh_token: "idp-refresh",
    })
    expect(calls[0]).toMatchObject({
      kind: "code",
      input: { code: "code-1", codeVerifier: VERIFIER, redirectUri: `${ORIGIN}/auth/callback` },
    })
  })

  it("refreshes with the refresh_token grant", async () => {
    expect((await invoke(request({ grant_type: "refresh_token", refresh_token: "r-1" }))).status).toBe(200)
    expect(calls[0]).toMatchObject({ kind: "refresh", input: { refreshToken: "r-1" } })
  })

  it("refuses a caller from an origin that is not a registered WebUI", async () => {
    for (const origin of [
      null,
      "null",
      "https://evil.example",
      `${ORIGIN}.evil.example`,
      ORIGIN.replace("https:", "http:"),
    ]) {
      const res = await invoke(request(codeGrant, origin))
      expect(res.status).toBe(400)
      expect(await res.json()).toEqual({ error: "invalid_client" })
    }
    expect(calls).toEqual([])
  })

  it("answers RFC 6749 errors for a malformed request", async () => {
    expect(await (await invoke(request({ ...codeGrant, code_verifier: "short" }))).json()).toEqual({
      error: "invalid_request",
    })
    expect(
      await (await invoke(request({ ...codeGrant, redirect_uri: "https://evil.example/auth/callback" }))).json(),
    ).toEqual({ error: "invalid_request" })
    expect(await (await invoke(request({ grant_type: "password" }))).json()).toEqual({
      error: "unsupported_grant_type",
    })
    expect(await (await invoke(request({ ...codeGrant, extra: "x" }))).json()).toEqual({ error: "invalid_request" })
    expect(await (await invoke(request(codeGrant, ORIGIN, true))).json()).toEqual({ error: "invalid_request" })
    expect(calls).toEqual([])
  })

  it("maps an identity provider refusal to invalid_grant and an outage to server_error without detail", async () => {
    upstream = "rejected"
    const refused = await invoke(request(codeGrant))
    expect(refused.status).toBe(400)
    expect(await refused.json()).toEqual({ error: "invalid_grant" })
    upstream = "unreachable"
    const failed = await invoke(request(codeGrant))
    expect(failed.status).toBe(502)
    expect(await failed.json()).toEqual({ error: "server_error" })
    upstream = "unavailable"
    const unavailable = await invoke(request(codeGrant))
    expect(unavailable.status).toBe(502)
    expect(await unavailable.json()).toEqual({ error: "server_error" })
  })

  it("is not served in the Community edition", async () => {
    editionPresent = false
    expect((await invoke(request(codeGrant))).status).toBe(404)
  })
})
