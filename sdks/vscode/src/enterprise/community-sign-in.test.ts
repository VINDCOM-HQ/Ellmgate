import { describe, expect, it } from "bun:test"
import { AppSignIn } from "@vindcom/platform-core/auth/app-sign-in"
import type { AuthorizationChallenge } from "@vindcom/platform-core/auth/authorization-challenge"
import { CommunityToken } from "@vindcom/platform-core/auth/community-token"
import { CommunitySignIn } from "./community-sign-in"
import { SignInFailure } from "./sign-in-failure"

const SESSION = "c2Vzc2lvbi1oYW5kbGUtd2l0aC1hdC1sZWFzdC00My1jaGFyYWN0ZXJz"
const PASSWORD = "correct horse battery staple"
const NEW_PASSWORD = "a brand new passphrase"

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

const SIGNED_IN: AppSignIn.Result = {
  kind: "signed_in",
  tokens: { accessToken: "at", refreshToken: "rt", idToken: "id", expiresAt: 1_000, scope: "openid email" },
}

type Harness = {
  readonly requests: CommunitySignIn.InputRequest[]
  readonly steps: AuthorizationChallenge.Step[]
  readonly prompts: CommunitySignIn.Prompts
  readonly client: CommunitySignIn.Client
}

function harness(answers: readonly (string | undefined)[], results: readonly AppSignIn.Result[]): Harness {
  const queue = [...answers]
  const replies = [...results]
  const requests: CommunitySignIn.InputRequest[] = []
  const steps: AuthorizationChallenge.Step[] = []
  return {
    requests,
    steps,
    prompts: {
      input: async (request) => {
        requests.push(request)
        return queue.shift()
      },
    },
    client: {
      discover: async () => ENDPOINTS,
      submit: async (attempt, step) => {
        expect(attempt.endpoints).toEqual(ENDPOINTS)
        expect(attempt.clientId).toBe("ellmgate-vscode")
        expect(attempt.scope).toBe("openid email")
        steps.push(step)
        const next = replies.shift()
        if (!next) throw new Error("no reply")
        return next
      },
    },
  }
}

describe("CommunitySignIn.signIn", () => {
  it("asks for the email in clear and the password masked, then stores millisecond expiry", async () => {
    const run = harness(["member@corp.example", PASSWORD], [SIGNED_IN])
    const tokens = await CommunitySignIn.signIn(CONFIG, run.prompts, run.client)
    expect(tokens).toEqual({
      accessToken: "at",
      refreshToken: "rt",
      idToken: "id",
      expiresAt: 1_000_000,
      scope: "openid email",
    })
    expect(run.requests.map((request) => request.password)).toEqual([false, true])
    expect(run.steps).toEqual([{ kind: "password", username: "member@corp.example", password: PASSWORD }])
  })

  it("never puts a password into the stored tokens", async () => {
    const run = harness(["member@corp.example", PASSWORD], [SIGNED_IN])
    const tokens = await CommunitySignIn.signIn(CONFIG, run.prompts, run.client)
    expect(JSON.stringify(tokens)).not.toContain(PASSWORD)
  })

  it("runs the forced change with two masked boxes and sends only the session and the new password", async () => {
    const run = harness(
      ["member@corp.example", "temporary-password", NEW_PASSWORD, NEW_PASSWORD],
      [{ kind: "password_change_required", authSession: SESSION }, SIGNED_IN],
    )
    await CommunitySignIn.signIn(CONFIG, run.prompts, run.client)
    expect(run.requests.map((request) => request.password)).toEqual([false, true, true, true])
    expect(run.requests[2]?.prompt).toBe("Choose a new password to finish signing in.")
    expect(run.requests[3]?.validate?.("different")).toBe("The two passwords do not match.")
    expect(run.requests[3]?.validate?.(NEW_PASSWORD)).toBeNull()
    expect(run.steps[1]).toEqual({ kind: "password_change", authSession: SESSION, newPassword: NEW_PASSWORD })
  })

  it("shows a password rule and asks again with the same session", async () => {
    const run = harness(
      ["member@corp.example", "temporary-password", "short", "short", NEW_PASSWORD, NEW_PASSWORD],
      [
        { kind: "password_change_required", authSession: SESSION },
        { kind: "invalid_new_password", authSession: SESSION, message: "Password must be at least 12 characters." },
        SIGNED_IN,
      ],
    )
    await CommunitySignIn.signIn(CONFIG, run.prompts, run.client)
    expect(run.requests[4]?.prompt).toBe("Password must be at least 12 characters.")
    expect(run.steps[2]).toEqual({ kind: "password_change", authSession: SESSION, newPassword: NEW_PASSWORD })
  })

  it("asks again after invalid credentials, keeping the email and showing the generic message", async () => {
    const run = harness(
      ["member@corp.example", "wrong", "member@corp.example", PASSWORD],
      [{ kind: "invalid_credentials" }, SIGNED_IN],
    )
    await CommunitySignIn.signIn(CONFIG, run.prompts, run.client)
    expect(run.requests[2]).toMatchObject({ prompt: "Invalid credentials.", value: "member@corp.example" })
  })

  it("stops with the shared message on a final refusal", async () => {
    const outcomes: readonly AppSignIn.Result[] = [
      { kind: "temporary_password_expired" },
      { kind: "rate_limited", retryAfterSeconds: 30 },
      { kind: "not_available" },
      { kind: "refused", error: "invalid_client" },
    ]
    for (const outcome of outcomes) {
      const run = harness(["member@corp.example", PASSWORD], [outcome])
      const failure = await CommunitySignIn.signIn(CONFIG, run.prompts, run.client).catch((error: unknown) => error)
      expect(failure).toBeInstanceOf(CommunitySignIn.Failed)
      if (outcome.kind !== "signed_in") expect(SignInFailure.text(failure)).toBe(AppSignIn.message(outcome))
    }
  })

  it("gives up after repeated failures", async () => {
    const answers = Array.from({ length: 10 }, (_, index) => (index % 2 === 0 ? "member@corp.example" : "wrong"))
    const run = harness(
      answers,
      Array.from({ length: 5 }, () => ({ kind: "invalid_credentials" as const })),
    )
    const failure = await CommunitySignIn.signIn(CONFIG, run.prompts, run.client).catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(CommunitySignIn.Failed)
    expect(run.steps).toHaveLength(5)
  })

  it("cancels quietly when a box is dismissed", async () => {
    const run = harness(["member@corp.example", undefined], [])
    const failure = await CommunitySignIn.signIn(CONFIG, run.prompts, run.client).catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(CommunitySignIn.Cancelled)
    expect(SignInFailure.text(failure)).toBeNull()
    expect(run.steps).toEqual([])
  })

  it("validates the email before sending anything", async () => {
    const run = harness(["member@corp.example", PASSWORD], [SIGNED_IN])
    await CommunitySignIn.signIn(CONFIG, run.prompts, run.client)
    expect(run.requests[0]?.validate?.("not-an-email")).toBe("Enter the email address you sign in with.")
    expect(run.requests[0]?.validate?.("member@corp.example")).toBeNull()
  })

  it("reports an unreachable server without its error text", async () => {
    const run = harness(["member@corp.example", PASSWORD], [])
    const client: CommunitySignIn.Client = {
      ...run.client,
      discover: async () => {
        throw new TypeError("connect ECONNREFUSED 10.0.0.1:443")
      },
    }
    const failure = await CommunitySignIn.signIn(CONFIG, run.prompts, client).catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(CommunitySignIn.Failed)
    expect(SignInFailure.text(failure)).toBe(AppSignIn.MESSAGES.unavailable)
  })
})

describe("CommunitySignIn.refresh", () => {
  it("refreshes at the token endpoint the local discovery names and keeps the previous ID token", async () => {
    const seen: Array<{ endpoint: string | null | undefined; clientId: string; refreshToken: string }> = []
    const refreshed = await CommunitySignIn.refresh(
      CONFIG,
      { accessToken: "old", refreshToken: "rt", idToken: "old-id", expiresAt: 0 },
      {
        discover: async (issuer) => {
          expect(issuer).toBe(CONFIG.issuer)
          return ENDPOINTS
        },
        refresh: async (endpoint, clientId, refreshToken) => {
          seen.push({ endpoint, clientId, refreshToken })
          return { accessToken: "new", refreshToken: "rt2", expiresAt: 2_000 }
        },
      },
    )
    expect(seen).toEqual([{ endpoint: ENDPOINTS.tokenEndpoint, clientId: "ellmgate-vscode", refreshToken: "rt" }])
    expect(refreshed).toEqual({ accessToken: "new", refreshToken: "rt2", idToken: "old-id", expiresAt: 2_000_000 })
  })

  it("passes a console refusal through so the gate can end the session", async () => {
    const refusal = new CommunityToken.RefreshRejected(400, "access_denied", "account_refused")
    const failure = await CommunitySignIn.refresh(
      CONFIG,
      { accessToken: "old", refreshToken: "rt", expiresAt: 0 },
      {
        discover: async () => ENDPOINTS,
        refresh: async () => {
          throw refusal
        },
      },
    ).catch((error: unknown) => error)
    expect(failure).toBe(refusal)
  })
})

describe("CommunitySignIn.revoke", () => {
  it("revokes the refresh token at the revocation endpoint the local discovery names", async () => {
    const seen: CommunityToken.Revocation[] = []
    const revocationEndpoint = `${CONFIG.issuer}/api/oidc/revoke`
    const revoked = await CommunitySignIn.revoke(CONFIG, "rt", {
      discover: async () => ({ ...ENDPOINTS, revocationEndpoint }),
      revoke: async (input) => {
        seen.push(input)
        return true
      },
    })
    expect(revoked).toBe(true)
    expect(seen).toEqual([{ endpoint: revocationEndpoint, clientId: "ellmgate-vscode", refreshToken: "rt" }])
  })

  it("reports false without throwing when the console cannot be reached", async () => {
    const revoked = await CommunitySignIn.revoke(CONFIG, "rt", {
      discover: async () => {
        throw new AppSignIn.Refused(AppSignIn.MESSAGES.unavailable)
      },
      revoke: async () => true,
    })
    expect(revoked).toBe(false)
  })
})

describe("CommunitySignIn.isCommunity", () => {
  it("is true only for the local issuer", () => {
    expect(CommunitySignIn.isCommunity("local")).toBe(true)
    expect(CommunitySignIn.isCommunity("entra")).toBe(false)
    expect(CommunitySignIn.isCommunity(undefined)).toBe(false)
  })
})
