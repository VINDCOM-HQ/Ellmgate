import { afterAll, beforeAll, beforeEach, describe, expect, it, mock } from "bun:test"
import { ConfigSignature } from "@vindcom/platform-core/security/config-signature"
import { SignInSettings } from "@vindcom/platform-core/auth/sign-in-settings"

const TENANT = "11111111-1111-4111-8111-111111111111"
const NONCE = ConfigSignature.newNonce()
const SETTINGS: SignInSettings.Document = {
  consoleUrl: "https://console.example.com",
  edition: "community",
  provider: "local",
  issuer: "https://console.example.com",
  clientIds: { desktop: "ellmgate-desktop", tui: "ellmgate-tui", vscode: "ellmgate-vscode" },
  scopes: ["openid", "profile", "email", "groups", "offline_access"],
  apiAudience: "ellmgate-gateway",
  tokenExchange: null,
}

let settings: SignInSettings.Document | null = SETTINGS
let keyPair: ConfigSignature.GeneratedKeyPair

mock.module("#lib/server/sign-in-settings.ts", () => ({ currentSignInSettings: async () => settings }))
mock.module("#lib/server/integration-access-key.ts", () => ({
  resolveConfiguredIntegrationTenantId: async () => TENANT,
}))
mock.module("#lib/server/config-signing-keys.ts", () => ({
  loadSigningMaterial: async () => ({
    tenantId: TENANT,
    kid: keyPair.kid,
    publicKey: keyPair.publicKey,
    privateKey: await ConfigSignature.importPrivateKey(keyPair.privateKeyPkcs8),
    chain: [],
  }),
}))

const { GET } = await import("./+server")

function request(headers: Record<string, string> = { [ConfigSignature.NONCE_HEADER]: NONCE }): Request {
  return new Request("https://console.example.com/api/v1/device/sign-in-settings", { headers })
}

async function call(req: Request = request()) {
  const res = await GET({ request: req } as never)
  return { res, text: await res.text() }
}

describe("GET /api/v1/device/sign-in-settings", () => {
  beforeAll(async () => {
    keyPair = await ConfigSignature.generateKeyPair()
  })

  beforeEach(() => {
    settings = SETTINGS
  })

  it("serves the settings signed with the config-signing key and bound to the request nonce", async () => {
    const { res, text } = await call()
    expect(res.status).toBe(200)
    expect(res.headers.get("cache-control")).toBe("no-store")
    expect(JSON.parse(text)).toEqual(SETTINGS)
    const verified = await ConfigSignature.verify({
      header: res.headers.get(ConfigSignature.SIGNATURE_HEADER),
      rawBody: text,
      typ: "sign_in_settings",
      anchor: { v: 1, tenantId: TENANT, keys: [{ kid: keyPair.kid, publicKey: keyPair.publicKey }] },
      expectedNonce: NONCE,
      expectedUserId: SignInSettings.SIGNATURE_PRINCIPAL,
    })
    expect(verified.ok).toBe(true)
  })

  it("is a pre-sign-in document: it needs no credential and a presented bearer changes nothing", async () => {
    const anonymous = await call()
    const withBearer = await call(
      request({ [ConfigSignature.NONCE_HEADER]: NONCE, authorization: "Bearer someone-elses-token" }),
    )
    expect(anonymous.res.status).toBe(200)
    expect(withBearer.res.status).toBe(200)
    expect(JSON.parse(withBearer.text)).toEqual(JSON.parse(anonymous.text))
  })

  it("refuses a request without a usable nonce", async () => {
    for (const headers of [
      {},
      { [ConfigSignature.NONCE_HEADER]: "short" },
      { [ConfigSignature.NONCE_HEADER]: "a b" },
    ]) {
      const { res, text } = await call(request(headers))
      expect(res.status).toBe(400)
      expect(JSON.parse(text).error.code).toBe("invalid_request")
    }
  })

  it("answers 503 with Retry-After while sign-in is not configured", async () => {
    settings = null
    const { res, text } = await call()
    expect(res.status).toBe(503)
    expect(res.headers.get("retry-after")).not.toBeNull()
    expect(JSON.parse(text).error.code).toBe("sign_in_not_configured")
  })

  it("never carries a client secret or the admin client", async () => {
    const { text } = await call()
    expect(text).not.toContain("secret")
    expect(Object.keys(JSON.parse(text)).sort()).toEqual(Object.keys(SETTINGS).sort())
  })
})

afterAll(() => {
  mock.restore()
})
