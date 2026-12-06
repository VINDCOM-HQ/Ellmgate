import { describe, expect, it } from "bun:test"
import { AuthorizationChallenge } from "./authorization-challenge"

const SESSION = "c2Vzc2lvbi1oYW5kbGUtd2l0aC1hdC1sZWFzdC00My1jaGFyYWN0ZXJz"

function classify(status: number, body: unknown, retryAfter: string | null = null) {
  return AuthorizationChallenge.classify(status, JSON.stringify(body), retryAfter)
}

describe("AuthorizationChallenge.form", () => {
  it("sends PKCE, the response type and the credentials, and never a redirect address", () => {
    const form = AuthorizationChallenge.form({
      clientId: "ellmgate-webui",
      scope: "openid email",
      codeChallenge: "challenge",
      step: { kind: "password", username: "a@corp.example", password: "pw" },
    })
    expect(Object.fromEntries(form)).toEqual({
      client_id: "ellmgate-webui",
      response_type: "code",
      scope: "openid email",
      code_challenge: "challenge",
      code_challenge_method: "S256",
      username: "a@corp.example",
      password: "pw",
    })
  })

  it("sends only the session and the new password for the forced change", () => {
    const form = AuthorizationChallenge.form({
      clientId: "ellmgate-vscode",
      scope: "openid",
      codeChallenge: "c",
      step: { kind: "password_change", authSession: SESSION, newPassword: "new" },
    })
    expect(form.get("auth_session")).toBe(SESSION)
    expect(form.get("new_password")).toBe("new")
    expect(form.has("password")).toBe(false)
    expect(form.has("username")).toBe(false)
  })
})

describe("AuthorizationChallenge.classify", () => {
  it("reads a code", () => {
    expect(classify(200, { authorization_code: "abc" })).toEqual({ kind: "code", authorizationCode: "abc" })
  })

  it("reads the forced change only with a session and the fixed description", () => {
    expect(
      classify(403, {
        error: "insufficient_authorization",
        error_description: "password_change_required",
        auth_session: SESSION,
      }),
    ).toEqual({ kind: "password_change_required", authSession: SESSION })
    expect(classify(403, { error: "insufficient_authorization", error_description: "other" })).toEqual({
      kind: "refused",
      error: "insufficient_authorization",
    })
  })

  it("answers every credential refusal the same way", () => {
    expect(classify(400, { error: "access_denied", error_description: "Invalid credentials" })).toEqual({
      kind: "invalid_credentials",
    })
    expect(classify(400, { error: "access_denied" })).toEqual({ kind: "invalid_credentials" })
    expect(classify(400, { error: "access_denied", error_description: "temporary_password_expired" })).toEqual({
      kind: "temporary_password_expired",
    })
  })

  it("keeps the session on a password rule rejection and strips control characters", () => {
    expect(
      classify(400, { error: "invalid_new_password", error_description: "Too\u0007short", auth_session: SESSION }),
    ).toEqual({ kind: "invalid_new_password", authSession: SESSION, message: "Too short" })
  })

  it("reads rate limits, an unavailable endpoint and an expired session", () => {
    expect(classify(429, { error: "rate_limited" }, "30")).toEqual({ kind: "rate_limited", retryAfterSeconds: 30 })
    expect(classify(429, {}, "nonsense")).toEqual({ kind: "rate_limited", retryAfterSeconds: 60 })
    expect(classify(429, {}, "999999")).toEqual({ kind: "rate_limited", retryAfterSeconds: 3600 })
    expect(classify(404, { error: "invalid_request" })).toEqual({ kind: "not_available" })
    expect(classify(400, { error: "invalid_session" })).toEqual({ kind: "session_expired" })
  })

  it("refuses a malformed reply without echoing it", () => {
    expect(AuthorizationChallenge.classify(400, "<html>", null)).toEqual({ kind: "refused", error: "invalid_reply" })
    expect(classify(400, { error: "Bad Error" })).toEqual({ kind: "refused", error: "invalid_reply" })
    expect(classify(200, { authorization_code: "" })).toEqual({ kind: "refused", error: "invalid_reply" })
    expect(AuthorizationChallenge.classify(400, null, null)).toEqual({ kind: "refused", error: "invalid_reply" })
  })
})
