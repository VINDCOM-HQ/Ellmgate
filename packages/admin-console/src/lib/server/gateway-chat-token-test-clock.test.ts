import { afterEach, beforeEach, describe, expect, it, mock } from "bun:test"
import { startTestClock, type TestClockHarness } from "@vindcom/admin-console-core/clock.test-support"

const HOUR_MS = 3_600_000

mock.module("#runtime-env", () => ({ env: () => ({ ADMIN_CONSOLE_URL: "http://localhost:5000" }) }))
mock.module("./local-issuer-tokens", () => ({
  LocalTokens: { issueAccessToken: async () => ({ token: "minted", expiresAt: 1 }) },
}))
mock.module("./identity-provider-issuer", () => ({
  IdentityProviderIssuer: { current: async () => "https://idp.example.com" },
}))
mock.module("./agent-session-assurance", () => ({
  AgentSessionAssurance: {
    readDeployment: async () => ({ assurance: "idp_auth_time", requireAuthTime: true }),
    absoluteTimeoutHours: async () => 8,
  },
}))
mock.module("./auth-mode", () => ({ resolveAuthMode: () => "sso" }))
mock.module("./gateway-user", () => ({ resolveDbUserIdForTenant: async () => "d0ae6ba9-e6a6-4d9a-a3f0-f920219be2cd" }))
mock.module("./credential-state-store", () => ({
  CredentialStateStore: { read: async () => ({ credentialVersion: 0, tokensValidAfter: null, enabled: true }) },
}))

const { issueGatewayAccessToken } = await import("./gateway-chat-token")

async function getGatewayChatToken(
  auth: Parameters<typeof issueGatewayAccessToken>[0],
  purpose: "assistant" | "chat" = "assistant",
): Promise<string> {
  const clientId = purpose === "chat" ? "ellmgate-console-chat" : "ellmgate-console"
  return (await issueGatewayAccessToken(auth, { clientId })).token
}

let clock: TestClockHarness

beforeEach(() => {
  clock = startTestClock()
})

afterEach(() => {
  clock.restore()
})

describe("agent session absolute timeout under the test clock", () => {
  it("a sign-in inside the absolute timeout expires once the clock passes it", async () => {
    const signedInAt = Math.floor((Date.now() - HOUR_MS) / 1000)
    const caller = {
      tenantId: "11111111-1111-4111-8111-111111111111",
      userId: "entra-oid",
      email: "user@example.com",
      roles: [],
      session: null,
      bearerAuthTime: signedInAt,
      bearerIssuedAt: signedInAt,
      credentialVersion: 0,
    }
    expect(await getGatewayChatToken(caller)).toBe("minted")
    clock.setOffset(8 * HOUR_MS)
    await expect(getGatewayChatToken(caller)).rejects.toMatchObject({ status: 401, code: "session_expired" })
  })
})
