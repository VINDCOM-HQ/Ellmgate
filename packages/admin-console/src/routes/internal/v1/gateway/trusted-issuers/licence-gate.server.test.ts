import { beforeEach, describe, expect, it, mock } from "bun:test"

const SERVICE_TOKEN = "s".repeat(40)
const CONSOLE_URL = "https://console.example.com"
const TENANT = "11111111-2222-4333-8444-555555555555"
const PUBLIC_KEY = { kty: "RSA", n: "modulus", e: "AQAB", alg: "RS256", use: "sig", kid: "kid-a" }

let licence: "licensed" | "unlicensed" | "unreadable" = "licensed"
let identityProviderRows: Array<Record<string, unknown>> = []

mock.module("#runtime-env", () => ({
  env: () => ({
    GATEWAY_TO_CONSOLE_TOKEN: SERVICE_TOKEN,
    ADMIN_CONSOLE_URL: CONSOLE_URL,
    ENCRYPTION_KEY: "a".repeat(64),
  }),
}))

mock.module("#db", () => ({
  db: () => ({
    select: () => ({ from: () => ({ where: () => ({ limit: async () => identityProviderRows }) }) }),
  }),
}))

mock.module("#lib/server/identity-provider-licence.ts", () => ({
  IDENTITY_PROVIDER_FEATURE: "oidcSso",
  requireIdentityProviderLicence: async () => undefined,
  deploymentLicensesIdentityProvider: async () => licence === "licensed",
  readIdentityProviderLicence: async () => {
    if (licence === "unreadable") throw new Error("database unavailable at 10.0.0.5")
    return licence === "licensed"
  },
}))

mock.module("#lib/server/local-issuer.ts", () => ({ getPublicJwks: async () => ({ keys: [PUBLIC_KEY] }) }))
mock.module("#lib/server/gateway-session-policy.ts", () => ({
  readDeploymentSessionPolicy: async () => ({ absoluteTimeoutHours: 24, idpSuppliesAuthTime: false }),
}))
mock.module("#lib/server/server-logger.ts", () => ({
  logger: { warn: () => {}, info: () => {}, error: () => {}, debug: () => {} },
}))
mock.module("#lib/server/gateway-trust-signature.ts", () => ({
  signGatewayTrustDocument: async (input: { version: string }) => `signed.${input.version}`,
}))
mock.module("#lib/server/enrollment/gateway-pollers.ts", () => ({ recordGatewayPoller: async () => undefined }))
mock.module("#lib/server/integration-access-key.ts", () => ({
  resolveConfiguredIntegrationTenantId: async () => TENANT,
}))
mock.module("#lib/server/gateway-device-policy-source.ts", () => ({ readGatewayDevicePolicy: async () => null }))
mock.module("#lib/server/console-assertion-keys.ts", () => ({ ConsoleAssertionKeys: { publish: async () => [] } }))
mock.module("#lib/server/logging-settings.ts", () => ({ loadGatewayLogging: async () => undefined }))

const { GET } = await import("./+server")

function authorised() {
  const url = new URL(`${CONSOLE_URL}/internal/v1/gateway/trusted-issuers`)
  const headers = new Headers({ authorization: `Bearer ${SERVICE_TOKEN}` })
  return { request: new Request(url, { headers }), url } as never
}

function enabledIdentityProvider(): Record<string, unknown> {
  return {
    provider: "entra",
    adminClientId: "admin-client",
    agentClientIds: ["agent-client"],
    webuiClientId: null,
    additionalAudiences: [],
    tenantDirectoryId: TENANT,
    domain: null,
    discoveryUrl: null,
    claimUserId: null,
    enabled: true,
  }
}

async function issuerKinds(): Promise<{ status: number; kinds: string[]; revision: string }> {
  const res = await GET(authorised())
  if (res.status !== 200) return { status: res.status, kinds: [], revision: "" }
  const body = (await res.json()) as { revision: string; issuers: Array<{ kind: string }> }
  return { status: res.status, kinds: body.issuers.map((entry) => entry.kind), revision: body.revision }
}

describe("trusted issuers through the real identity provider licence gate", () => {
  beforeEach(() => {
    licence = "licensed"
    identityProviderRows = [enabledIdentityProvider()]
  })

  it("publishes the identity provider on a licence that includes oidcSso", async () => {
    expect((await issuerKinds()).kinds).toEqual(["local", "enterprise"])
  })

  it("publishes only the local issuer, with a new revision, once the licence is confirmed missing", async () => {
    const licensed = await issuerKinds()
    licence = "unlicensed"
    const unlicensed = await issuerKinds()
    expect(unlicensed.status).toBe(200)
    expect(unlicensed.kinds).toEqual(["local"])
    expect(unlicensed.revision).not.toBe(licensed.revision)
  })

  it("answers a generic 5xx when the licence cannot be read, so the gateway keeps its last good document", async () => {
    licence = "unreadable"
    const res = await GET(authorised())
    expect(res.status).toBeGreaterThanOrEqual(500)
    const text = await res.text()
    expect(text).not.toContain("10.0.0.5")
    expect(text).not.toContain("database")
  })
})
