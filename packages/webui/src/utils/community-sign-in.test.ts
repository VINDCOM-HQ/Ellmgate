import { describe, it, expect, afterEach, mock } from "bun:test"
import type { AuthMode } from "@vindcom/platform-core/auth/auth-mode"
import { CommunitySignIn } from "./community-sign-in"
import type { ClientEvents } from "./client-events"

const signal: AuthMode.Signal = {
  mode: "local",
  edition: "community",
  localLoginEnabled: true,
  issuer: "https://console.test",
  oidcProvider: null,
  oidcClientId: null,
  oidcDiscoveryUrl: null,
  oidcScopes: null,
}

const SESSION = "c2Vzc2lvbi1oYW5kbGUtd2l0aC1hdC1sZWFzdC00My1jaGFyYWN0ZXJz"

const DISCOVERY = {
  issuer: "https://console.test",
  token_endpoint: "https://console.test/api/oidc/token",
  authorization_challenge_endpoint: "https://console.test/api/oidc/authorize-challenge",
}

type Call = { readonly url: string; readonly body: URLSearchParams | null; readonly credentials?: RequestCredentials }

function fakeConsole(replies: readonly Response[]): { fetchFn: typeof fetch; calls: Call[] } {
  const calls: Call[] = []
  const queue = [...replies]
  const fn = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    calls.push({
      url,
      body: typeof init?.body === "string" ? new URLSearchParams(init.body) : null,
      credentials: init?.credentials,
    })
    if (url.endsWith("/.well-known/openid-configuration")) return Response.json(DISCOVERY)
    const next = queue.shift()
    if (!next) throw new TypeError("network")
    return next
  }
  return { fetchFn: fn as typeof fetch, calls }
}

const TOKENS = { access_token: "at", token_type: "Bearer", refresh_token: "rt", id_token: "id", expires_in: 900 }
const CREDENTIALS = { email: "member@corp.example", password: "correct horse battery staple" }
const NEW_PASSWORD = {
  authSession: SESSION,
  newPassword: "a-long-new-password",
  confirmPassword: "a-long-new-password",
}

function storageSnapshot(): string {
  const read = (storage: Storage | undefined) =>
    storage
      ? Array.from({ length: storage.length }, (_, index) => storage.getItem(storage.key(index) ?? "")).join()
      : ""
  return `${read(globalThis.sessionStorage)}|${read(globalThis.localStorage)}`
}

afterEach(() => {
  mock.restore()
})

describe("CommunitySignIn.submitCredentials", () => {
  it("signs in at the challenge endpoint and exchanges the code without cookies or a redirect", async () => {
    const fake = fakeConsole([Response.json({ authorization_code: "code" }), Response.json(TOKENS)])
    const outcome = await CommunitySignIn.submitCredentials(signal, CREDENTIALS, { fetchFn: fake.fetchFn })
    expect(outcome).toMatchObject({ kind: "signed_in", tokens: { accessToken: "at", refreshToken: "rt" } })
    const challenge = fake.calls.find((call) => call.url === DISCOVERY.authorization_challenge_endpoint)
    const token = fake.calls.find((call) => call.url === DISCOVERY.token_endpoint)
    expect(challenge?.body?.get("client_id")).toBe("ellmgate-webui")
    expect(challenge?.body?.get("username")).toBe(CREDENTIALS.email)
    expect(challenge?.body?.get("code_challenge_method")).toBe("S256")
    expect(token?.body?.has("redirect_uri")).toBe(false)
    expect(token?.body?.has("password")).toBe(false)
    expect(fake.calls.every((call) => call.credentials === "omit")).toBe(true)
  })

  it("moves to the forced change with the session held only in the returned state", async () => {
    const before = storageSnapshot()
    const fake = fakeConsole([
      Response.json(
        { error: "insufficient_authorization", error_description: "password_change_required", auth_session: SESSION },
        { status: 403 },
      ),
    ])
    const outcome = await CommunitySignIn.submitCredentials(signal, CREDENTIALS, { fetchFn: fake.fetchFn })
    expect(outcome).toEqual({ kind: "change_password", authSession: SESSION, message: null })
    expect(storageSnapshot()).toBe(before)
    expect(storageSnapshot()).not.toContain(SESSION)
    expect(storageSnapshot()).not.toContain(CREDENTIALS.password)
  })

  it("answers wrong credentials with the fixed message only", async () => {
    const fake = fakeConsole([
      Response.json({ error: "access_denied", error_description: "<b>injected</b>" }, { status: 400 }),
    ])
    expect(await CommunitySignIn.submitCredentials(signal, CREDENTIALS, { fetchFn: fake.fetchFn })).toEqual({
      kind: "credentials",
      message: "Invalid credentials.",
    })
  })

  it("reports the rate limit with the wait the server names", async () => {
    const fake = fakeConsole([
      new Response(JSON.stringify({ error: "rate_limited" }), { status: 429, headers: { "Retry-After": "42" } }),
    ])
    expect(await CommunitySignIn.submitCredentials(signal, CREDENTIALS, { fetchFn: fake.fetchFn })).toEqual({
      kind: "credentials",
      message: "Too many attempts. Try again in 42 seconds.",
    })
  })

  it("asks for both fields before calling the server", async () => {
    const fake = fakeConsole([])
    expect(
      await CommunitySignIn.submitCredentials(signal, { email: "", password: "" }, { fetchFn: fake.fetchFn }),
    ).toEqual({ kind: "credentials", message: CommunitySignIn.MISSING_MESSAGE })
    expect(fake.calls).toEqual([])
  })

  it("reports an unreachable server without detail", async () => {
    const fake = fakeConsole([])
    const outcome = await CommunitySignIn.submitCredentials(signal, CREDENTIALS, { fetchFn: fake.fetchFn })
    expect(outcome).toEqual({ kind: "credentials", message: "The sign-in server could not be reached." })
  })
})

describe("CommunitySignIn client-side failure reports", () => {
  function reports(): { readonly seen: ClientEvents.Report[]; readonly report: (r: ClientEvents.Report) => void } {
    const seen: ClientEvents.Report[] = []
    return { seen, report: (r) => seen.push(r) }
  }

  it("reports input that failed client-side validation, and nothing about the input", async () => {
    const sink = reports()
    const fake = fakeConsole([])
    await CommunitySignIn.submitCredentials(
      signal,
      { email: "a", password: "" },
      { fetchFn: fake.fetchFn, report: sink.report },
    )
    expect(sink.seen).toEqual([{ code: "sign_in_failed_client", errorCode: "invalid_input" }])
    expect(fake.calls).toEqual([])
  })

  it("reports a sign-in server the browser could not reach", async () => {
    const sink = reports()
    const fake = fakeConsole([])
    await CommunitySignIn.submitCredentials(signal, CREDENTIALS, { fetchFn: fake.fetchFn, report: sink.report })
    expect(sink.seen).toEqual([{ code: "sign_in_failed_client", errorCode: "unreachable" }])
    expect(JSON.stringify(sink.seen)).not.toContain(CREDENTIALS.email)
  })

  it("reports a fetch that threw before any request left, such as an illegal invocation", async () => {
    const sink = reports()
    const broken = Object.assign(
      async (): Promise<Response> => {
        throw new TypeError("Illegal invocation")
      },
      { preconnect: globalThis.fetch.preconnect },
    )
    await CommunitySignIn.submitCredentials(signal, CREDENTIALS, { fetchFn: broken, report: sink.report })
    expect(sink.seen).toEqual([{ code: "sign_in_failed_client", errorCode: "unreachable" }])
  })

  it("does not report a refusal the console already audits", async () => {
    const sink = reports()
    const fake = fakeConsole([
      Response.json({ error: "access_denied", error_description: "<b>injected</b>" }, { status: 400 }),
    ])
    await CommunitySignIn.submitCredentials(signal, CREDENTIALS, { fetchFn: fake.fetchFn, report: sink.report })
    expect(sink.seen).toEqual([])
  })

  it("does not report a password mismatch the user can fix", async () => {
    const sink = reports()
    await CommunitySignIn.submitNewPassword(
      signal,
      { authSession: SESSION, newPassword: "a-long-new-password", confirmPassword: "different-password" },
      { report: sink.report },
    )
    expect(sink.seen).toEqual([])
  })
})

describe("CommunitySignIn.submitNewPassword", () => {
  it("refuses mismatched passwords locally", async () => {
    const fake = fakeConsole([])
    const outcome = await CommunitySignIn.submitNewPassword(
      signal,
      { ...NEW_PASSWORD, confirmPassword: "different-password" },
      { fetchFn: fake.fetchFn },
    )
    expect(outcome).toEqual({
      kind: "change_password",
      authSession: SESSION,
      message: CommunitySignIn.MISMATCH_MESSAGE,
    })
    expect(fake.calls).toEqual([])
  })

  it("sends the session and the new password and signs in", async () => {
    const fake = fakeConsole([Response.json({ authorization_code: "code" }), Response.json(TOKENS)])
    const outcome = await CommunitySignIn.submitNewPassword(signal, NEW_PASSWORD, { fetchFn: fake.fetchFn })
    expect(outcome.kind).toBe("signed_in")
    const challenge = fake.calls.find((call) => call.url === DISCOVERY.authorization_challenge_endpoint)
    expect(challenge?.body?.get("auth_session")).toBe(SESSION)
    expect(challenge?.body?.has("password")).toBe(false)
  })

  it("stays on the change form with the console's password rule", async () => {
    const fake = fakeConsole([
      Response.json(
        {
          error: "invalid_new_password",
          error_description: "Password must be at least 12 characters.",
          auth_session: SESSION,
        },
        { status: 400 },
      ),
    ])
    expect(await CommunitySignIn.submitNewPassword(signal, NEW_PASSWORD, { fetchFn: fake.fetchFn })).toEqual({
      kind: "change_password",
      authSession: SESSION,
      message: "Password must be at least 12 characters.",
    })
  })

  it("returns to the credentials form when the session expired", async () => {
    const fake = fakeConsole([Response.json({ error: "invalid_session" }, { status: 400 })])
    expect(await CommunitySignIn.submitNewPassword(signal, NEW_PASSWORD, { fetchFn: fake.fetchFn })).toEqual({
      kind: "credentials",
      message: "The sign-in took too long. Sign in again.",
    })
  })
})

describe("CommunitySignIn.returnPath", () => {
  it("keeps only same-origin app paths", () => {
    const origin = "https://webui.test"
    expect(CommunitySignIn.returnPath("/chat?x=1", origin)).toBe("/chat?x=1")
    expect(CommunitySignIn.returnPath("https://webui.test/s/1#a", origin)).toBe("/s/1#a")
    expect(CommunitySignIn.returnPath("https://evil.test/", origin)).toBe("/")
    expect(CommunitySignIn.returnPath("//evil.test/", origin)).toBe("/")
    expect(CommunitySignIn.returnPath("/login?reason=x", origin)).toBe("/")
    expect(CommunitySignIn.returnPath(null, origin)).toBe("/")
  })
})
