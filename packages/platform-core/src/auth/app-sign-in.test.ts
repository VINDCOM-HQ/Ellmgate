import { describe, expect, it } from "bun:test"
import { AppSignIn } from "./app-sign-in"

const ISSUER = "https://console.example"
const ENDPOINTS: AppSignIn.Endpoints = {
  issuer: ISSUER,
  tokenEndpoint: `${ISSUER}/api/oidc/token`,
  challengeEndpoint: `${ISSUER}/api/oidc/authorize-challenge`,
}

type Seen = { readonly url: string; readonly init: RequestInit | undefined }

function fakeFetch(replies: readonly Response[], seen: Seen[]): typeof fetch {
  const queue = [...replies]
  const fn = async (input: string | URL | Request, init?: RequestInit) => {
    seen.push({ url: String(input), init })
    const next = queue.shift()
    if (!next) throw new Error("no reply")
    return next
  }
  return fn as typeof fetch
}

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...headers } })
}

function attempt(fetchFn: typeof fetch): AppSignIn.Attempt {
  return {
    endpoints: ENDPOINTS,
    clientId: "ellmgate-webui",
    scope: "openid email",
    options: { allowLoopbackHttp: false, fetchFn },
  }
}

describe("AppSignIn.discover", () => {
  it("reads the challenge and token endpoints from the issuer's own origin", async () => {
    const seen: Seen[] = []
    const document = {
      issuer: ISSUER,
      token_endpoint: ENDPOINTS.tokenEndpoint,
      authorization_challenge_endpoint: ENDPOINTS.challengeEndpoint,
    }
    const found = await AppSignIn.discover(`${ISSUER}/`, {
      allowLoopbackHttp: false,
      fetchFn: fakeFetch([json(document)], seen),
    })
    expect(found).toEqual(ENDPOINTS)
    expect(seen[0]?.url).toBe(`${ISSUER}/.well-known/openid-configuration`)
    expect(seen[0]?.init?.credentials).toBe("omit")
    expect(seen[0]?.init?.redirect).toBe("error")
  })

  it("reads a same-origin revocation endpoint and drops a foreign one", async () => {
    const document = {
      issuer: ISSUER,
      token_endpoint: ENDPOINTS.tokenEndpoint,
      authorization_challenge_endpoint: ENDPOINTS.challengeEndpoint,
    }
    const own = await AppSignIn.discover(ISSUER, {
      allowLoopbackHttp: false,
      fetchFn: fakeFetch([json({ ...document, revocation_endpoint: `${ISSUER}/api/oidc/revoke` })], []),
    })
    expect(own.revocationEndpoint).toBe(`${ISSUER}/api/oidc/revoke`)
    const foreign = await AppSignIn.discover(ISSUER, {
      allowLoopbackHttp: false,
      fetchFn: fakeFetch([json({ ...document, revocation_endpoint: "https://evil.example/revoke" })], []),
    })
    expect(foreign.revocationEndpoint).toBeUndefined()
    expect(foreign.tokenEndpoint).toBe(ENDPOINTS.tokenEndpoint)
  })

  it("refuses a foreign endpoint, a renamed issuer, plain http and a missing challenge endpoint", async () => {
    const options = (reply: Response) => ({ allowLoopbackHttp: false, fetchFn: fakeFetch([reply], []) })
    const base = { issuer: ISSUER, token_endpoint: ENDPOINTS.tokenEndpoint }
    await expect(
      AppSignIn.discover(
        ISSUER,
        options(json({ ...base, authorization_challenge_endpoint: "https://evil.example/c" })),
      ),
    ).rejects.toThrow(AppSignIn.MESSAGES.invalid)
    await expect(
      AppSignIn.discover(
        ISSUER,
        options(
          json({
            ...base,
            issuer: "https://other.example",
            authorization_challenge_endpoint: ENDPOINTS.challengeEndpoint,
          }),
        ),
      ),
    ).rejects.toThrow(AppSignIn.MESSAGES.invalid)
    await expect(AppSignIn.discover(ISSUER, options(json(base)))).rejects.toThrow(AppSignIn.MESSAGES.invalid)
    await expect(AppSignIn.discover("http://console.example", options(json(base)))).rejects.toThrow(
      AppSignIn.MESSAGES.insecure,
    )
  })

  it("allows loopback http only when asked", async () => {
    const issuer = "http://127.0.0.1:5173"
    const document = {
      issuer,
      token_endpoint: `${issuer}/api/oidc/token`,
      authorization_challenge_endpoint: `${issuer}/api/oidc/authorize-challenge`,
    }
    const found = await AppSignIn.discover(issuer, {
      allowLoopbackHttp: true,
      fetchFn: fakeFetch([json(document)], []),
    })
    expect(found.challengeEndpoint).toBe(document.authorization_challenge_endpoint)
  })
})

describe("AppSignIn.submit", () => {
  it("binds the code to a fresh verifier and exchanges it at the token endpoint without a redirect address", async () => {
    const seen: Seen[] = []
    const fetchFn = fakeFetch(
      [
        json({ authorization_code: "the-code" }),
        json({ access_token: "at", token_type: "Bearer", refresh_token: "rt", id_token: "id", expires_in: 900 }),
      ],
      seen,
    )
    const result = await AppSignIn.submit(attempt(fetchFn), {
      kind: "password",
      username: "member@corp.example",
      password: "correct horse battery staple",
    })
    expect(result.kind).toBe("signed_in")
    if (result.kind === "signed_in") expect(result.tokens).toMatchObject({ accessToken: "at", refreshToken: "rt" })
    const challenge = new URLSearchParams(String(seen[0]?.init?.body))
    const token = new URLSearchParams(String(seen[1]?.init?.body))
    expect(seen[0]?.url).toBe(ENDPOINTS.challengeEndpoint)
    expect(challenge.get("code_challenge_method")).toBe("S256")
    expect(token.get("code")).toBe("the-code")
    expect(token.get("code_verifier")?.length).toBeGreaterThanOrEqual(43)
    expect(token.has("redirect_uri")).toBe(false)
    expect(token.has("password")).toBe(false)
    expect(seen.every((call) => call.init?.credentials === "omit")).toBe(true)
  })

  it("returns the forced change without calling the token endpoint", async () => {
    const seen: Seen[] = []
    const session = "c2Vzc2lvbi1oYW5kbGUtd2l0aC1hdC1sZWFzdC00My1jaGFyYWN0ZXJz"
    const fetchFn = fakeFetch(
      [
        json(
          { error: "insufficient_authorization", error_description: "password_change_required", auth_session: session },
          403,
        ),
      ],
      seen,
    )
    const result = await AppSignIn.submit(attempt(fetchFn), {
      kind: "password",
      username: "a@b.example",
      password: "t",
    })
    expect(result).toEqual({ kind: "password_change_required", authSession: session })
    expect(seen).toHaveLength(1)
  })

  it("never shows a raw server reply", async () => {
    const fetchFn = fakeFetch([json({ error: "invalid_client", error_description: "<b>x</b>" }, 400)], [])
    const result = await AppSignIn.submit(attempt(fetchFn), {
      kind: "password",
      username: "a@b.example",
      password: "t",
    })
    expect(result).toEqual({ kind: "refused", error: "invalid_client" })
    if (result.kind !== "signed_in") expect(AppSignIn.message(result)).toBe("The sign-in server refused this app.")
  })

  it("reports an unreachable server as unavailable", async () => {
    const fetchFn = fakeFetch([], [])
    await expect(
      AppSignIn.submit(attempt(fetchFn), { kind: "password", username: "a@b.example", password: "t" }),
    ).rejects.toThrow(AppSignIn.MESSAGES.unavailable)
  })
})
