import { createHash, randomBytes } from "node:crypto"
import { test, expect } from "@playwright/test"

const EMAIL = process.env.E2E_LOCAL_EMAIL?.trim() ?? ""
const PASSWORD = process.env.E2E_LOCAL_PASSWORD ?? ""
const CLIENT_ID = "ellmgate-tui"

function pkce(): { readonly verifier: string; readonly challenge: string } {
  const verifier = randomBytes(48).toString("base64url")
  return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") }
}

function challengeForm(challenge: string, password: string): Record<string, string> {
  return {
    client_id: CLIENT_ID,
    response_type: "code",
    scope: "openid email",
    code_challenge: challenge,
    code_challenge_method: "S256",
    username: EMAIL,
    password,
  }
}

test.describe("app sign-in through the authorization challenge API (Community local issuer)", () => {
  test.skip(!EMAIL || !PASSWORD, "Set E2E_LOCAL_EMAIL and E2E_LOCAL_PASSWORD for a local-auth console")

  test("issues a single-use code bound to the PKCE verifier, with no cookie and no browser page", async ({
    request,
  }) => {
    const discovery = await request.get("/.well-known/openid-configuration")
    expect(discovery.ok()).toBe(true)
    const document = await discovery.json()
    expect(document.authorization_challenge_endpoint).toMatch(/\/api\/oidc\/authorize-challenge$/)
    expect(document).not.toHaveProperty("authorization_endpoint")

    const { verifier, challenge } = pkce()
    const issued = await request.post("/api/oidc/authorize-challenge", { form: challengeForm(challenge, PASSWORD) })
    expect(issued.status()).toBe(200)
    expect(issued.headers()["cache-control"]).toBe("no-store")
    expect(issued.headers()["set-cookie"]).toBeUndefined()
    const { authorization_code: code } = await issued.json()

    const wrongVerifier = await request.post("/api/oidc/token", {
      form: { grant_type: "authorization_code", client_id: CLIENT_ID, code, code_verifier: pkce().verifier },
    })
    expect(wrongVerifier.status()).toBe(400)

    const { verifier: second, challenge: secondChallenge } = pkce()
    const again = await request.post("/api/oidc/authorize-challenge", {
      form: challengeForm(secondChallenge, PASSWORD),
    })
    const { authorization_code: secondCode } = await again.json()
    const tokens = await request.post("/api/oidc/token", {
      form: { grant_type: "authorization_code", client_id: CLIENT_ID, code: secondCode, code_verifier: second },
    })
    expect(tokens.status()).toBe(200)
    expect((await tokens.json()).token_type).toBe("Bearer")
    const replay = await request.post("/api/oidc/token", {
      form: { grant_type: "authorization_code", client_id: CLIENT_ID, code: secondCode, code_verifier: second },
    })
    expect(replay.status()).toBe(400)
    expect(verifier).not.toBe(second)
  })

  test("answers a wrong password with the generic refusal", async ({ request }) => {
    const refused = await request.post("/api/oidc/authorize-challenge", {
      form: challengeForm(pkce().challenge, `${PASSWORD}-wrong`),
    })
    expect(refused.status()).toBe(400)
    expect(await refused.json()).toEqual({ error: "access_denied", error_description: "Invalid credentials" })
  })

  test("serves no app sign-in page or browser authorization endpoint", async ({ request }) => {
    for (const path of ["/sign-in", "/sign-in/device", "/device", "/api/oidc/authorize"]) {
      const response = await request.get(path, { maxRedirects: 0 })
      expect(response.status(), path).toBe(404)
    }
  })
})
