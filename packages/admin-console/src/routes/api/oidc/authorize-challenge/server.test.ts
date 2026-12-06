import { afterAll, beforeEach, describe, expect, it, mock } from "bun:test"
import {
  CHALLENGE,
  MEMBER,
  NEW_PASSWORD,
  PASSWORD,
  VERIFIER,
  challengeRequest,
  changeStep,
  installChallengeMocks,
  invoke,
  loadChallengeRoute,
  passwordStep,
  policyRejection,
  rateLimitRejection,
  resetState,
  state,
  storedCodes,
} from "./challenge.test-fixture"

installChallengeMocks(mock)
await loadChallengeRoute()
const { verifyPkceS256, consumeAuthCode } = await import("#lib/server/oidc-authz.ts")

afterAll(() => {
  mock.restore()
})

async function forcedChangeSession(): Promise<string> {
  state.identity = { ...MEMBER, mustChangePassword: true }
  state.resolved = { ...MEMBER, mustChangePassword: true }
  const body = await (await invoke(passwordStep())).json()
  return body.auth_session
}

describe("POST /api/oidc/authorize-challenge, password step", () => {
  beforeEach(resetState)

  it("answers an authorization code bound to the client, the PKCE challenge, the scope, the user and the credential version", async () => {
    const res = await invoke(passwordStep())
    expect(res.status).toBe(200)
    expect(res.headers.get("cache-control")).toBe("no-store")
    expect(res.headers.get("set-cookie")).toBeNull()
    const body = await res.json()
    expect(Object.keys(body)).toEqual(["authorization_code"])
    expect(storedCodes()).toEqual([
      expect.objectContaining({
        sub: MEMBER.userUuid,
        tid: "tenant",
        clientId: "ellmgate-tui",
        codeChallenge: CHALLENGE,
        scope: "openid email",
        credentialVersion: 3,
        groups: [],
      }),
    ])
    expect(storedCodes()[0]).not.toHaveProperty("redirectUri")
  })

  it("ignores console cookies: a request carrying them signs in exactly as one without", async () => {
    const request = passwordStep()
    const withCookie = new Request(request, {
      headers: { ...Object.fromEntries(request.headers), Cookie: "__session=s3ss10n; __csrf=c" },
    })
    const res = await invoke(withCookie)
    expect(res.status).toBe(200)
    expect(res.headers.get("set-cookie")).toBeNull()
  })

  it("keeps the code single use, short lived and usable only with the matching verifier", async () => {
    const { authorization_code: code } = await (await invoke(passwordStep())).json()
    expect(state.ttls).toContain(60)
    const first = await consumeAuthCode(code)
    expect(first).not.toBeNull()
    expect(verifyPkceS256(VERIFIER, String(first?.codeChallenge))).toBe(true)
    expect(verifyPkceS256(`${VERIFIER}x`, String(first?.codeChallenge))).toBe(false)
    expect(await consumeAuthCode(code)).toBeNull()
    const { authorization_code: expiring } = await (await invoke(passwordStep())).json()
    state.now += 61_000
    expect(await consumeAuthCode(expiring)).toBeNull()
  })

  it("audits the app sign-in with the user id only and never the password or the email", async () => {
    await invoke(passwordStep())
    expect(state.audits).toEqual([
      {
        event: "local.app_sign_in",
        details: {
          tenantId: "tenant",
          userId: MEMBER.userUuid,
          ip: "unknown",
          path: "/api/oidc/authorize-challenge",
          reason: "success",
          subjectSpace: "console",
        },
      },
    ])
    const serialised = JSON.stringify(state.audits)
    expect(serialised).not.toContain(PASSWORD)
    expect(serialised).not.toContain("member@corp.example")
  })

  it("answers an unknown account, a wrong password, a disabled, a locked and a suspended account identically", async () => {
    const replies: Array<{ status: number; body: unknown; verifyCalls: number }> = []
    const record = async (request: Request) => {
      const before = state.verifyCalls
      const res = await invoke(request)
      replies.push({ status: res.status, body: await res.json(), verifyCalls: state.verifyCalls - before })
    }
    state.identity = null
    await record(passwordStep({ username: "nobody@corp.example" }))
    state.identity = MEMBER
    await record(passwordStep({ password: "wrong password" }))
    state.identity = null
    await record(passwordStep())
    state.identity = MEMBER
    state.suspended = true
    await record(passwordStep())
    state.suspended = false
    state.locked = true
    await record(passwordStep())
    const expected = { error: "access_denied", error_description: "Invalid credentials" }
    for (const reply of replies)
      expect({ status: reply.status, body: reply.body }).toEqual({ status: 400, body: expected })
    expect(replies.slice(0, 4).map((reply) => reply.verifyCalls)).toEqual([1, 1, 1, 1])
    expect(storedCodes()).toEqual([])
    expect(JSON.stringify(state.audits)).not.toContain(PASSWORD)
  })

  it("counts failures towards the account lockout", async () => {
    state.identity = null
    await invoke(passwordStep())
    expect(state.lockoutFailures).toBe(1)
    expect(state.audits.map((audit) => [audit.event, audit.details.reason])).toEqual([
      ["local.app_sign_in", "invalid_credentials"],
    ])
    expect(state.audits[0]?.details).not.toHaveProperty("userId")
    expect(state.audits[0]?.details).toHaveProperty("usernameHash")
  })

  it("counts a correct password on a suspended account as a failure, so lockout reveals nothing", async () => {
    state.suspended = true
    await invoke(passwordStep())
    expect(state.lockoutFailures).toBe(1)
    expect(state.lockoutClears).toBe(0)
    state.suspended = false
    await invoke(passwordStep())
    expect(state.lockoutClears).toBe(1)
  })

  it("refuses control characters in the username before any lookup", async () => {
    const res = await invoke(passwordStep({ username: "member\u0000@corp.example" }))
    expect(await res.json()).toEqual({ error: "invalid_request" })
    expect(state.verifyCalls).toBe(0)
  })

  it("rate limits per account and address before verifying, with Retry-After", async () => {
    state.rateLimited = true
    const res = await invoke(passwordStep())
    expect(res.status).toBe(429)
    expect(res.headers.get("retry-after")).toBe("42")
    expect(res.headers.get("cache-control")).toBe("no-store")
    expect(await res.json()).toEqual({ error: "rate_limited" })
    expect(state.verifyCalls).toBe(0)
  })

  it("refuses an expired temporary password without issuing anything", async () => {
    state.identity = { ...MEMBER, mustChangePassword: true, temporaryPasswordExpired: true }
    const res = await invoke(passwordStep())
    expect(await res.json()).toEqual({ error: "access_denied", error_description: "temporary_password_expired" })
    expect(storedCodes()).toEqual([])
  })

  it("is not served while an external identity provider is configured", async () => {
    state.authMode = "sso"
    const res = await invoke(passwordStep())
    expect(res.status).toBe(404)
    expect(state.verifyCalls).toBe(0)
  })
})

describe("POST /api/oidc/authorize-challenge, request validation", () => {
  beforeEach(resetState)

  it("allows only the registered first-party apps", async () => {
    for (const clientId of ["ellmgate-tui", "ellmgate-desktop", "ellmgate-vscode", "ellmgate-webui"]) {
      expect((await invoke(passwordStep({ client_id: clientId }))).status, clientId).toBe(200)
    }
    for (const clientId of ["ellmgate-console", "ellmgate-console-chat", "other", "", "__proto__"]) {
      const res = await invoke(passwordStep({ client_id: clientId }))
      expect(await res.json(), clientId).toEqual({ error: "invalid_client" })
    }
  })

  it("requires S256 PKCE and response_type=code", async () => {
    const refused = [{ code_challenge_method: "plain" }, { code_challenge: "too-short" }, { response_type: "token" }]
    for (const overrides of refused) {
      expect(await (await invoke(passwordStep(overrides))).json()).toEqual({ error: "invalid_request" })
    }
    const missing = challengeRequest({
      client_id: "ellmgate-tui",
      response_type: "code",
      username: "a@b.c",
      password: "x",
    })
    expect(await (await invoke(missing)).json()).toEqual({ error: "invalid_request" })
    expect(state.verifyCalls).toBe(0)
  })

  it("refuses an unknown scope, a JSON body, unknown and repeated fields", async () => {
    expect(await (await invoke(passwordStep({ scope: "openid admin" }))).json()).toEqual({ error: "invalid_scope" })
    const json = new Request("https://console.test/api/oidc/authorize-challenge", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ client_id: "ellmgate-tui" }),
    })
    expect(await (await invoke(json)).json()).toEqual({ error: "invalid_request" })
    expect(await (await invoke(passwordStep({ redirect_uri: "http://127.0.0.1:1/cb" }))).json()).toEqual({
      error: "invalid_request",
    })
    const repeatedPasswordForm = new URLSearchParams({
      client_id: "ellmgate-tui",
      response_type: "code",
      code_challenge: CHALLENGE,
      code_challenge_method: "S256",
      username: "a@b.c",
      password: PASSWORD,
    })
    const repeated = new Request("https://console.test/api/oidc/authorize-challenge", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: `${repeatedPasswordForm}&password=other`,
    })
    expect(await (await invoke(repeated)).json()).toEqual({ error: "invalid_request" })
    expect(state.verifyCalls).toBe(0)
  })
})

describe("POST /api/oidc/authorize-challenge, forced password change", () => {
  beforeEach(resetState)

  it("answers insufficient_authorization with a session and issues no code", async () => {
    state.identity = { ...MEMBER, mustChangePassword: true }
    const res = await invoke(passwordStep())
    expect(res.status).toBe(403)
    const body = await res.json()
    expect(body.error).toBe("insufficient_authorization")
    expect(body.error_description).toBe("password_change_required")
    expect(body.auth_session).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(storedCodes()).toEqual([])
    expect([...state.redis.keys()].some((key) => key.includes(body.auth_session))).toBe(false)
  })

  it("changes the password and issues a code bound to the new credential version, once", async () => {
    const session = await forcedChangeSession()
    const res = await invoke(changeStep(session))
    expect(res.status).toBe(200)
    expect(state.changes).toHaveLength(1)
    expect(state.changes[0]).toMatchObject({ newPassword: NEW_PASSWORD })
    expect(storedCodes()[0]).toMatchObject({ credentialVersion: 4, clientId: "ellmgate-tui" })
    expect(state.auditLogs[0]).toMatchObject({ action: "password.change", resource: "user_password" })
    expect(JSON.stringify(state.auditLogs)).not.toContain(NEW_PASSWORD)
    expect(await (await invoke(changeStep(session))).json()).toEqual({ error: "invalid_session" })
  })

  it("keeps the session after a password rule rejection and ends it after five tries", async () => {
    const session = await forcedChangeSession()
    state.changeError = policyRejection("Password must be at least 12 characters.")
    for (let attempt = 1; attempt < 5; attempt += 1) {
      const res = await invoke(changeStep(session))
      expect(res.status).toBe(400)
      expect(await res.json()).toEqual({
        error: "invalid_new_password",
        error_description: "Password must be at least 12 characters.",
        auth_session: session,
      })
    }
    expect(await (await invoke(changeStep(session))).json()).toEqual({ error: "invalid_session" })
    expect(await (await invoke(changeStep(session))).json()).toEqual({ error: "invalid_session" })
  })

  it("passes the change rate limit through as 429", async () => {
    const session = await forcedChangeSession()
    state.changeError = rateLimitRejection()
    const res = await invoke(changeStep(session))
    expect(res.status).toBe(429)
    expect(res.headers.get("retry-after")).toBe("60")
  })

  it("refuses a session presented by another app, an expired session and an unknown one", async () => {
    const session = await forcedChangeSession()
    expect(await (await invoke(changeStep(session, { client_id: "ellmgate-webui" }))).json()).toEqual({
      error: "invalid_session",
    })
    expect(await (await invoke(changeStep(session))).json()).toEqual({ error: "invalid_session" })
    const expired = await forcedChangeSession()
    state.resolved = { ...MEMBER, mustChangePassword: true, temporaryPasswordExpired: true }
    expect(await (await invoke(changeStep(expired))).json()).toEqual({ error: "invalid_session" })
    const later = await forcedChangeSession()
    state.now += 301_000
    expect(await (await invoke(changeStep(later))).json()).toEqual({ error: "invalid_session" })
    expect(await (await invoke(changeStep("x".repeat(43)))).json()).toEqual({ error: "invalid_session" })
    expect(state.changes).toEqual([])
  })

  it("refuses the change once the credential version moved, the account was suspended or no change is due", async () => {
    const moved = await forcedChangeSession()
    state.resolved = { ...MEMBER, mustChangePassword: true, credentialVersion: 9 }
    expect(await (await invoke(changeStep(moved))).json()).toEqual({ error: "invalid_session" })
    const suspended = await forcedChangeSession()
    state.suspended = true
    expect(await (await invoke(changeStep(suspended))).json()).toEqual({ error: "invalid_session" })
    state.suspended = false
    const done = await forcedChangeSession()
    state.resolved = MEMBER
    expect(await (await invoke(changeStep(done))).json()).toEqual({ error: "invalid_session" })
    expect(state.changes).toEqual([])
  })
})
