import { describe, it, expect, mock, beforeEach } from "bun:test"

const TENANT_ID = "11111111-1111-4111-8111-111111111111"
const USER_DB_ID = "d0ae6ba9-e6a6-4d9a-a3f0-f920219be2cd"
const LOCAL_IDP_ID = "local:owner@example.com"

let resolvedDbUserId: string | null = USER_DB_ID
let lastIssueSubject: string | undefined
let lastIssueClientId: string | undefined
let lastIssueAuthTime: number | undefined
let lastIssueCredentialVersion: number | undefined

mock.module("#runtime-env", () => ({
  env: () => ({ ADMIN_CONSOLE_URL: "http://localhost:5000" }),
}))

mock.module("./local-issuer-tokens", () => ({
  LocalTokens: {
    issueAccessToken: async (input: {
      subject: string
      clientId?: string
      authTime?: number
      credentialVersion?: number
    }) => {
      lastIssueCredentialVersion = input.credentialVersion
      lastIssueSubject = input.subject
      lastIssueClientId = input.clientId
      lastIssueAuthTime = input.authTime
      return { token: `minted-for:${input.subject}`, expiresAt: 1 }
    },
  },
}))

let requireAuthTime = true
let absoluteHours = 24
let localMode = false
mock.module("./identity-provider-issuer", () => ({
  IdentityProviderIssuer: { current: async () => "https://idp.example.com" },
}))
mock.module("./agent-session-assurance", () => ({
  AgentSessionAssurance: {
    readDeployment: async () => ({ assurance: requireAuthTime ? "idp_auth_time" : "engine_tracked", requireAuthTime }),
    absoluteTimeoutHours: async () => absoluteHours,
  },
}))
mock.module("./auth-mode", () => ({ resolveAuthMode: () => (localMode ? "local" : "sso") }))

mock.module("./gateway-user", () => ({
  resolveDbUserIdForTenant: async () => resolvedDbUserId,
}))

let credentialState: { credentialVersion: number; tokensValidAfter: Date | null; enabled: boolean } | null = null
const credentialReads: string[] = []
mock.module("./credential-state-store", () => ({
  CredentialStateStore: {
    read: async (_tenantId: string, subject: string) => {
      credentialReads.push(subject)
      return credentialState
    },
  },
}))

const { issueGatewayAccessToken } = await import("./gateway-chat-token")

async function getGatewayChatToken(
  auth: Parameters<typeof issueGatewayAccessToken>[0],
  purpose: "assistant" | "chat" = "assistant",
): Promise<string> {
  const clientId = purpose === "chat" ? "ellmgate-console-chat" : "ellmgate-console"
  return (await issueGatewayAccessToken(auth, { clientId })).token
}

describe("getGatewayChatToken", () => {
  beforeEach(() => {
    resolvedDbUserId = USER_DB_ID
    lastIssueSubject = undefined
    lastIssueAuthTime = undefined
    lastIssueCredentialVersion = undefined
    credentialState = null
    credentialReads.length = 0
    requireAuthTime = true
    absoluteHours = 24
    localMode = false
  })

  const nowSeconds = () => Math.floor(Date.now() / 1000)
  const bearerCaller = (claims: { bearerAuthTime?: number; bearerIssuedAt?: number }) => ({
    tenantId: TENANT_ID,
    userId: "entra-oid",
    email: "user@example.com",
    roles: [],
    session: null,
    ...claims,
  })

  it("takes a bearer caller's sign-in time from its verified token", async () => {
    const authTime = nowSeconds() - 600
    await getGatewayChatToken(bearerCaller({ bearerAuthTime: authTime, bearerIssuedAt: nowSeconds() }))
    expect(lastIssueAuthTime).toBe(authTime)
  })

  it("refuses a bearer caller without auth_time when the deployment or local sign-in requires it", async () => {
    await expect(getGatewayChatToken(bearerCaller({ bearerIssuedAt: nowSeconds() }))).rejects.toMatchObject({
      status: 401,
      code: "reauthentication_required",
    })
    requireAuthTime = false
    localMode = true
    await expect(getGatewayChatToken(bearerCaller({ bearerIssuedAt: nowSeconds() }))).rejects.toMatchObject({
      status: 401,
      code: "reauthentication_required",
    })
  })

  it("uses the verified issue time on a deployment that does not require auth_time", async () => {
    requireAuthTime = false
    const issuedAt = nowSeconds() - 60
    await getGatewayChatToken(bearerCaller({ bearerIssuedAt: issuedAt }))
    expect(lastIssueAuthTime).toBe(issuedAt)
    await expect(getGatewayChatToken(bearerCaller({}))).rejects.toMatchObject({ status: 401 })
  })

  it("refuses a sign-in older than the absolute timeout, and only then", async () => {
    absoluteHours = 8
    await expect(
      getGatewayChatToken(bearerCaller({ bearerAuthTime: nowSeconds() - 9 * 3600, bearerIssuedAt: nowSeconds() })),
    ).rejects.toMatchObject({ status: 401, code: "session_expired" })
    absoluteHours = 0
    await getGatewayChatToken(bearerCaller({ bearerAuthTime: nowSeconds() - 9 * 3600, bearerIssuedAt: nowSeconds() }))
    expect(lastIssueAuthTime).toBe(nowSeconds() - 9 * 3600)
    await expect(
      getGatewayChatToken(bearerCaller({ bearerAuthTime: nowSeconds() - 25 * 3600, bearerIssuedAt: nowSeconds() })),
    ).rejects.toMatchObject({ status: 401, code: "session_expired" })
    absoluteHours = 8
    await expect(
      getGatewayChatToken({
        tenantId: TENANT_ID,
        userId: "entra-oid",
        email: "user@example.com",
        roles: [],
        session: { idpToken: "", createdAt: Date.now() - 9 * 3600 * 1000 } as never,
      }),
    ).rejects.toMatchObject({ status: 401, code: "session_expired" })
  })

  it("stamps the token with the console session's login time", async () => {
    await getGatewayChatToken({
      tenantId: TENANT_ID,
      userId: "entra-oid",
      email: "user@example.com",
      roles: ["admin"],
      session: { idpToken: "", createdAt: 1_800_000_000_999 } as never,
    })
    expect(lastIssueAuthTime).toBe(1_800_000_000)
    await expect(
      getGatewayChatToken({ tenantId: TENANT_ID, userId: "entra-oid", email: "user@example.com", roles: [] }),
    ).rejects.toMatchObject({ status: 401 })
  })

  it("mints a local token even when the session carries an IdP token", async () => {
    const token = await getGatewayChatToken({
      tenantId: TENANT_ID,
      userId: "entra-oid",
      email: "user@example.com",
      roles: ["admin"],
      session: { idpToken: "sso-access-token", createdAt: Date.now() } as never,
    })

    expect(token).not.toBe("sso-access-token")
    expect(lastIssueSubject).toBe(USER_DB_ID)
    expect(token).toBe(`minted-for:${USER_DB_ID}`)
  })

  it("gives one human one principal regardless of which session branch fires", async () => {
    const withIdpToken = await getGatewayChatToken({
      tenantId: TENANT_ID,
      userId: "entra-oid",
      email: "user@example.com",
      roles: ["admin"],
      session: { idpToken: "sso-access-token", createdAt: Date.now() } as never,
    })
    const withoutIdpToken = await getGatewayChatToken({
      tenantId: TENANT_ID,
      userId: "entra-oid",
      email: "user@example.com",
      roles: ["admin"],
      session: { idpToken: "", createdAt: Date.now() } as never,
    })

    expect(withIdpToken).toBe(withoutIdpToken)
  })

  it("throws when the session identity cannot be resolved, never falling back to the raw IdP token", async () => {
    resolvedDbUserId = null
    await expect(
      getGatewayChatToken({
        tenantId: TENANT_ID,
        userId: "entra-oid",
        email: "user@example.com",
        roles: ["admin"],
        session: { idpToken: "sso-access-token", createdAt: Date.now() } as never,
      }),
    ).rejects.toMatchObject({ status: 401 })
  })

  it("issues the gateway token for the client id it is given", async () => {
    const auth = {
      tenantId: TENANT_ID,
      userId: LOCAL_IDP_ID,
      email: "owner@example.com",
      roles: ["admin"],
      session: { idpToken: "", createdAt: Date.now() } as never,
    }
    await getGatewayChatToken(auth)
    expect(lastIssueClientId).toBe("ellmgate-console")
    await getGatewayChatToken(auth, "chat")
    expect(lastIssueClientId).toBe("ellmgate-console-chat")
  })

  it("mints a local token with the database user UUID as subject", async () => {
    const token = await getGatewayChatToken({
      tenantId: TENANT_ID,
      userId: LOCAL_IDP_ID,
      email: "owner@example.com",
      roles: ["admin"],
      session: { idpToken: "", createdAt: Date.now() } as never,
    })
    expect(lastIssueSubject).toBe(USER_DB_ID)
    expect(token).toBe(`minted-for:${USER_DB_ID}`)
  })

  it("throws when the local identity cannot be resolved to a UUID", async () => {
    resolvedDbUserId = null
    await expect(
      getGatewayChatToken({
        tenantId: TENANT_ID,
        userId: LOCAL_IDP_ID,
        email: "owner@example.com",
        roles: ["admin"],
      }),
    ).rejects.toMatchObject({ status: 401 })
  })

  it("stamps the gateway token with the caller's credential version so the gateway can refuse it after a change", async () => {
    await getGatewayChatToken({
      tenantId: TENANT_ID,
      userId: LOCAL_IDP_ID,
      email: "owner@example.com",
      roles: [],
      credentialVersion: 6,
      session: { idpToken: "", createdAt: Date.now(), credentialVersion: 6 } as never,
    })
    expect(lastIssueCredentialVersion).toBe(6)
  })

  it("stamps an identity provider bearer with the user's current credential version after a change", async () => {
    const epoch = nowSeconds() - 120
    credentialState = { credentialVersion: 4, tokensValidAfter: new Date(epoch * 1000), enabled: true }
    await getGatewayChatToken(bearerCaller({ bearerAuthTime: epoch + 10, bearerIssuedAt: epoch + 10 }))
    expect(credentialReads).toEqual(["entra-oid"])
    expect(lastIssueCredentialVersion).toBe(4)
  })

  it("refuses to mint from an identity provider bearer issued before the user's credential change", async () => {
    const epoch = nowSeconds() - 120
    credentialState = { credentialVersion: 4, tokensValidAfter: new Date(epoch * 1000), enabled: true }
    await expect(
      getGatewayChatToken(bearerCaller({ bearerAuthTime: epoch - 10, bearerIssuedAt: epoch - 1 })),
    ).rejects.toMatchObject({ status: 401, code: "reauthentication_required" })
    expect(lastIssueCredentialVersion).toBeUndefined()
  })

  it("stamps version 0 for an identity provider bearer whose user has never changed credentials", async () => {
    await getGatewayChatToken(bearerCaller({ bearerAuthTime: nowSeconds() - 60, bearerIssuedAt: nowSeconds() }))
    expect(lastIssueCredentialVersion).toBe(0)
  })

  it("keeps the version a console credential already carries without reading it again", async () => {
    credentialState = { credentialVersion: 9, tokensValidAfter: null, enabled: true }
    await getGatewayChatToken({ ...bearerCaller({ bearerAuthTime: nowSeconds() - 60 }), credentialVersion: 3 })
    expect(credentialReads).toEqual([])
    expect(lastIssueCredentialVersion).toBe(3)
  })
})
