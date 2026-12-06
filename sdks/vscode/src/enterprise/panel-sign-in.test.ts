import { describe, expect, it } from "bun:test"
import { AppSignIn } from "@vindcom/platform-core/auth/app-sign-in"
import type { AuthorizationChallenge } from "@vindcom/platform-core/auth/authorization-challenge"
import type { CommunitySignIn } from "./community-sign-in"
import { PanelSignIn } from "./panel-sign-in"

const SESSION = "c2Vzc2lvbi1oYW5kbGUtd2l0aC1hdC1sZWFzdC00My1jaGFyYWN0ZXJz"
const PASSWORD = "correct horse battery staple"

const CONFIG: CommunitySignIn.Config = {
  issuer: "https://console.example",
  clientId: "ellmgate-vscode",
  scopes: ["openid", "email"],
  allowLoopbackHttp: false,
}

const ENDPOINTS: AppSignIn.Endpoints = {
  issuer: CONFIG.issuer,
  tokenEndpoint: `${CONFIG.issuer}/api/oidc/token`,
  challengeEndpoint: `${CONFIG.issuer}/api/oidc/authorize-challenge`,
}

function client(result: AppSignIn.Result | Error, steps: AuthorizationChallenge.Step[] = []): CommunitySignIn.Client {
  return {
    discover: async () => ENDPOINTS,
    submit: async (attempt, step) => {
      expect(attempt.clientId).toBe("ellmgate-vscode")
      expect(attempt.scope).toBe("openid email")
      steps.push(step)
      if (result instanceof Error) throw result
      return result
    },
  }
}

describe("PanelSignIn.password", () => {
  it("sends the trimmed email with the password and returns millisecond-expiry tokens", async () => {
    const steps: AuthorizationChallenge.Step[] = []
    const reply = await PanelSignIn.password(
      CONFIG,
      { email: "  member@corp.example ", password: PASSWORD },
      client(
        {
          kind: "signed_in",
          tokens: { accessToken: "at", refreshToken: "rt", idToken: "id", expiresAt: 1_000, scope: "openid email" },
        },
        steps,
      ),
    )
    expect(reply).toEqual({
      kind: "signed_in",
      tokens: { accessToken: "at", refreshToken: "rt", idToken: "id", expiresAt: 1_000_000, scope: "openid email" },
    })
    expect(steps).toEqual([{ kind: "password", username: "member@corp.example", password: PASSWORD }])
  })

  it("asks for the credentials again with a closed notice code after a refusal", async () => {
    const credentials = { email: "member@corp.example", password: PASSWORD }
    expect(await PanelSignIn.password(CONFIG, credentials, client({ kind: "invalid_credentials" }))).toEqual({
      kind: "credentials",
      notice: { code: "invalid_credentials" },
    })
    expect(await PanelSignIn.password(CONFIG, credentials, client({ kind: "session_expired" }))).toEqual({
      kind: "credentials",
      notice: { code: "session_expired" },
    })
    expect(
      await PanelSignIn.password(CONFIG, credentials, client({ kind: "rate_limited", retryAfterSeconds: 30 })),
    ).toEqual({ kind: "credentials", notice: { code: "rate_limited", retryAfterSeconds: 30 } })
    expect(await PanelSignIn.password(CONFIG, credentials, client({ kind: "refused", error: "x" }))).toEqual({
      kind: "credentials",
      notice: { code: "refused" },
    })
  })

  it("moves to the forced password change and keeps the server session on the host side", async () => {
    const reply = await PanelSignIn.password(
      CONFIG,
      { email: "member@corp.example", password: PASSWORD },
      client({ kind: "password_change_required", authSession: SESSION }),
    )
    expect(reply).toEqual({
      kind: "password_change",
      authSession: SESSION,
      notice: { code: "password_change_required" },
    })
  })

  it("reports an unreachable server without its error text", async () => {
    const reply = await PanelSignIn.password(
      CONFIG,
      { email: "member@corp.example", password: PASSWORD },
      client(new Error("ECONNREFUSED 10.0.0.1:443 secret detail")),
    )
    expect(reply).toEqual({ kind: "credentials", notice: { code: "unavailable" } })
  })

  it("reports a refused discovery by its closed code", async () => {
    const refusing: CommunitySignIn.Client = {
      discover: async () => {
        throw new AppSignIn.Refused(AppSignIn.MESSAGES.insecure)
      },
      submit: async () => ({ kind: "invalid_credentials" }),
    }
    const reply = await PanelSignIn.password(CONFIG, { email: "member@corp.example", password: PASSWORD }, refusing)
    expect(reply).toEqual({ kind: "credentials", notice: { code: "insecure" } })
  })
})

describe("PanelSignIn.newPassword", () => {
  it("sends only the server session and the new password", async () => {
    const steps: AuthorizationChallenge.Step[] = []
    const reply = await PanelSignIn.newPassword(
      CONFIG,
      { authSession: SESSION, newPassword: "a brand new passphrase" },
      client({ kind: "signed_in", tokens: { accessToken: "at", refreshToken: "rt", expiresAt: 2 } }, steps),
    )
    expect(reply).toEqual({ kind: "signed_in", tokens: { accessToken: "at", refreshToken: "rt", expiresAt: 2_000 } })
    expect(steps).toEqual([{ kind: "password_change", authSession: SESSION, newPassword: "a brand new passphrase" }])
  })

  it("passes the server's password rule through with the same session", async () => {
    const reply = await PanelSignIn.newPassword(
      CONFIG,
      { authSession: SESSION, newPassword: "short" },
      client({ kind: "invalid_new_password", authSession: SESSION, message: "Use at least 12 characters." }),
    )
    expect(reply).toEqual({
      kind: "password_change",
      authSession: SESSION,
      notice: { code: "invalid_new_password", rule: "Use at least 12 characters." },
    })
  })

  it("goes back to the credentials when the change session has expired", async () => {
    const reply = await PanelSignIn.newPassword(
      CONFIG,
      { authSession: SESSION, newPassword: "a brand new passphrase" },
      client({ kind: "session_expired" }),
    )
    expect(reply).toEqual({ kind: "credentials", notice: { code: "session_expired" } })
  })
})
