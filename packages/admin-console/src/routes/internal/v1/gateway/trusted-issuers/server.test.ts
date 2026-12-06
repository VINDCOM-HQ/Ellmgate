import { beforeEach, describe, expect, it, mock } from "bun:test"
import { ApiError } from "#lib/server/api-utils.ts"
import type { GatewayIdentityProvider } from "#lib/server/identity-provider-types.ts"

const SERVICE_TOKEN = "s".repeat(40)
const CONSOLE_URL = "https://console.example.com"
const TENANT = "11111111-2222-4333-8444-555555555555"
const PUBLIC_KEY = { kty: "RSA", n: "modulus", e: "AQAB", alg: "RS256", use: "sig", kid: "kid-a" }

const envState: { GATEWAY_TO_CONSOLE_TOKEN?: string; ADMIN_CONSOLE_URL: string } = {
  GATEWAY_TO_CONSOLE_TOKEN: SERVICE_TOKEN,
  ADMIN_CONSOLE_URL: CONSOLE_URL,
}

const mockReadForGateway = mock(async (): Promise<GatewayIdentityProvider | null> => null)
const mockGetPublicJwks = mock(async () => ({ keys: [PUBLIC_KEY] }))
type DeploymentSessionPolicy = { absoluteTimeoutHours: number | null; idpSuppliesAuthTime: boolean }
const policy = (absoluteTimeoutHours: number | null, idpSuppliesAuthTime = false): DeploymentSessionPolicy => ({
  absoluteTimeoutHours,
  idpSuppliesAuthTime,
})
const mockAbsoluteTimeoutHours = mock(async (): Promise<DeploymentSessionPolicy> => policy(24))
const mockWarn = mock((_message: string, _context?: Record<string, unknown>) => {})

mock.module("#runtime-env", () => ({ env: () => envState }))

mock.module("#lib/server/identity-provider-store.ts", () => ({
  IdentityProviderStore: { readForGateway: mockReadForGateway },
}))

mock.module("#lib/server/local-issuer.ts", () => ({ getPublicJwks: mockGetPublicJwks }))

mock.module("#lib/server/gateway-session-policy.ts", () => ({
  readDeploymentSessionPolicy: mockAbsoluteTimeoutHours,
}))

mock.module("#lib/server/server-logger.ts", () => ({
  logger: { warn: mockWarn, info: () => {}, error: () => {}, debug: () => {} },
}))

const mockSign = mock(async (input: { rawBody: string; version: string }) => `signed.${input.version}`)
mock.module("#lib/server/gateway-trust-signature.ts", () => ({ signGatewayTrustDocument: mockSign }))

type DevicePolicyWire = {
  mode: "enforce" | "report"
  attestationMaxAgeHours: number
  exemptClients: Array<{ issuer: "local" | "enterprise"; clientId: string }>
}
const mockDevicePolicy = mock(
  async (_tenantId: string, _identityProvider: GatewayIdentityProvider | null): Promise<DevicePolicyWire | null> =>
    null,
)
const pollers: Request[] = []
mock.module("#lib/server/enrollment/gateway-pollers.ts", () => ({
  recordGatewayPoller: async (request: Request) => {
    pollers.push(request)
  },
}))
mock.module("#lib/server/integration-access-key.ts", () => ({
  resolveConfiguredIntegrationTenantId: async () => TENANT,
}))
mock.module("#lib/server/gateway-device-policy-source.ts", () => ({ readGatewayDevicePolicy: mockDevicePolicy }))

const ASSERTION_KEY = {
  kty: "RSA",
  n: "assertion-modulus",
  e: "AQAB",
  alg: "RS256",
  use: "sig",
  kid: "ca1-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
}
const published: string[] = []
const mockPublish = mock(async (tenantId: string): Promise<unknown[]> => {
  published.push(tenantId)
  return [ASSERTION_KEY]
})
mock.module("#lib/server/console-assertion-keys.ts", () => ({
  ConsoleAssertionKeys: { publish: mockPublish },
}))

type GatewayLogging = { level: "error" | "warn" | "info" | "debug" }
const mockGatewayLogging = mock(async (_tenantId: string): Promise<GatewayLogging | undefined> => undefined)
mock.module("#lib/server/logging-settings.ts", () => ({ loadGatewayLogging: mockGatewayLogging }))

const { GET } = await import("./+server")

function event(init: { authorization?: string; cookie?: string; query?: string } = {}) {
  const headers = new Headers()
  if (init.authorization !== undefined) headers.set("authorization", init.authorization)
  if (init.cookie) headers.set("cookie", init.cookie)
  const url = new URL(`${CONSOLE_URL}/internal/v1/gateway/trusted-issuers${init.query ?? ""}`)
  return { request: new Request(url, { headers }), url } as never
}

const authorised = () => event({ authorization: `Bearer ${SERVICE_TOKEN}` })

describe("GET /internal/v1/gateway/trusted-issuers", () => {
  beforeEach(() => {
    envState.GATEWAY_TO_CONSOLE_TOKEN = SERVICE_TOKEN
    mockReadForGateway.mockReset()
    mockReadForGateway.mockImplementation(async () => null)
    mockGetPublicJwks.mockReset()
    mockGetPublicJwks.mockImplementation(async () => ({ keys: [PUBLIC_KEY] }))
    mockWarn.mockClear()
    mockSign.mockClear()
    mockAbsoluteTimeoutHours.mockReset()
    mockAbsoluteTimeoutHours.mockImplementation(async () => policy(24))
    mockDevicePolicy.mockReset()
    mockDevicePolicy.mockImplementation(async () => null)
    mockPublish.mockClear()
    published.length = 0
    mockGatewayLogging.mockReset()
    mockGatewayLogging.mockImplementation(async () => undefined)
  })

  it("omits the logging member until a log level is configured", async () => {
    const body = await (await GET(authorised())).json()
    expect("logging" in body).toBe(false)
    expect(mockGatewayLogging.mock.calls[0]?.[0]).toBe(TENANT)
  })

  it("delivers the gateway log level signed and changes the revision when it changes", async () => {
    const unset = (await (await GET(authorised())).json()) as { revision: string }
    mockGatewayLogging.mockImplementation(async () => ({ level: "debug" }))
    const response = await GET(authorised())
    const raw = await response.text()
    const body = JSON.parse(raw) as { revision: string; logging?: GatewayLogging }
    expect(body.logging).toEqual({ level: "debug" })
    expect(body.revision).not.toBe(unset.revision)
    expect(mockSign).toHaveBeenLastCalledWith({ rawBody: raw, version: body.revision })
    mockGatewayLogging.mockImplementation(async () => ({ level: "warn" }))
    const warn = (await (await GET(authorised())).json()) as { revision: string }
    expect(warn.revision).not.toBe(body.revision)
  })

  it("publishes the deployment tenant's console assertion keys apart from the local issuer keys, signed", async () => {
    const response = await GET(authorised())
    expect(response.status).toBe(200)
    const raw = await response.text()
    const body = JSON.parse(raw) as {
      revision: string
      consoleAssertionKeys?: { keys: unknown[] }
      issuers: Array<{ kind: string; jwks?: { keys: Array<{ kid: string }> } }>
    }
    expect(published).toEqual([TENANT])
    expect(body.consoleAssertionKeys).toEqual({ keys: [ASSERTION_KEY] })
    expect(body.issuers.find((issuer) => issuer.kind === "local")?.jwks?.keys.map((key) => key.kid)).toEqual(["kid-a"])
    expect(mockSign).toHaveBeenCalledWith({ rawBody: raw, version: body.revision })
  })

  it("does not create or publish assertion keys before authenticating the gateway", async () => {
    await GET(event())
    expect(mockPublish).not.toHaveBeenCalled()
  })

  it("omits the device policy while Require enrolled device is off", async () => {
    const body = await (await GET(authorised())).json()
    expect("devicePolicy" in body).toBe(false)
    expect(mockDevicePolicy.mock.calls[0]?.[0]).toBe(TENANT)
    expect(mockDevicePolicy.mock.calls[0]?.[1]).toBeNull()
  })

  it("hands the identity provider to the device policy so a dedicated WebUI client id can be exempted", async () => {
    const identityProvider: GatewayIdentityProvider = {
      provider: "entra",
      adminClientId: "admin-client",
      agentClientIds: ["agent-client"],
      webuiClientId: "webui-spa",
      additionalAudiences: [],
      tenantDirectoryId: TENANT,
      domain: null,
      discoveryUrl: null,
      claimUserId: null,
      enabled: true,
    }
    mockReadForGateway.mockImplementation(async () => identityProvider)
    await GET(authorised())
    expect(mockDevicePolicy.mock.calls.at(-1)?.[1]).toEqual(identityProvider)
  })

  it("signs the device policy into the trust document when Require enrolled device is on", async () => {
    const off = await (await GET(authorised())).json()
    mockDevicePolicy.mockImplementation(async () => ({
      mode: "enforce",
      attestationMaxAgeHours: 24,
      exemptClients: [
        { issuer: "local", clientId: "ellmgate-console" },
        { issuer: "local", clientId: "ellmgate-console-chat" },
        { issuer: "local", clientId: "ellmgate-webui" },
      ],
    }))
    const res = await GET(authorised())
    const text = await res.text()
    const body = JSON.parse(text)
    expect(body.devicePolicy).toEqual({
      mode: "enforce",
      attestationMaxAgeHours: 24,
      exemptClients: [
        { issuer: "local", clientId: "ellmgate-console" },
        { issuer: "local", clientId: "ellmgate-console-chat" },
        { issuer: "local", clientId: "ellmgate-webui" },
      ],
    })
    expect(body.revision).not.toBe(off.revision)
    expect(mockSign.mock.calls.at(-1)?.[0]).toMatchObject({ rawBody: text, version: body.revision })
  })

  it("does not read the device policy or record a poller before authenticating the gateway", async () => {
    pollers.length = 0
    await GET(event())
    expect(mockDevicePolicy).not.toHaveBeenCalled()
    expect(pollers).toEqual([])
  })

  it("records every authenticated trusted-issuers poll as a gateway poller", async () => {
    pollers.length = 0
    await GET(authorised())
    expect(pollers).toHaveLength(1)
  })

  it("delivers the deployment's absolute timeout in the signed document", async () => {
    mockAbsoluteTimeoutHours.mockImplementation(async () => policy(8))
    const res = await GET(authorised())
    const text = await res.text()
    expect(JSON.parse(text).sessionPolicy).toEqual({ absoluteTimeoutHours: 8 })
    expect(mockSign.mock.calls[0]?.[0]).toMatchObject({ rawBody: text })
  })

  it("delivers the 24 hour default before a deployment tenant is configured", async () => {
    mockAbsoluteTimeoutHours.mockImplementation(async () => policy(null))
    const res = await GET(authorised())
    expect(res.status).toBe(200)
    expect((await res.json()).sessionPolicy).toEqual({ absoluteTimeoutHours: 24 })
  })

  it("requires auth_time from the enterprise identity provider when the deployment assurance is idp_auth_time", async () => {
    mockReadForGateway.mockImplementation(async () => ({
      provider: "entra",
      adminClientId: "admin-client",
      agentClientIds: ["agent-client"],
      additionalAudiences: [],
      tenantDirectoryId: TENANT,
      domain: null,
      discoveryUrl: null,
      claimUserId: null,
      enabled: true,
    }))
    mockAbsoluteTimeoutHours.mockImplementation(async () => policy(24, true))
    type Issuers = { issuers: Array<{ kind: string; requireAuthTime: boolean }> }
    const enterprise = (body: Issuers) => body.issuers.find((entry) => entry.kind === "enterprise")?.requireAuthTime
    const local = (body: Issuers) => body.issuers.find((entry) => entry.kind === "local")?.requireAuthTime
    const required = (await (await GET(authorised())).json()) as Issuers
    expect(enterprise(required)).toBe(true)
    expect(local(required)).toBe(true)
    mockAbsoluteTimeoutHours.mockImplementation(async () => policy(24, false))
    const tracked = (await (await GET(authorised())).json()) as Issuers
    expect(enterprise(tracked)).toBe(false)
    expect(local(tracked)).toBe(true)
  })

  it("does not read the session policy before authenticating the gateway", async () => {
    await GET(event())
    expect(mockAbsoluteTimeoutHours).not.toHaveBeenCalled()
  })

  it("returns a generic 500 rather than a default when the session policy cannot be read", async () => {
    mockAbsoluteTimeoutHours.mockImplementation(async () => {
      throw new Error('relation "tenant" does not exist at /srv/app/db.ts:3')
    })
    const res = await GET(authorised())
    expect(res.status).toBe(500)
    expect(mockSign).not.toHaveBeenCalled()
    expect(await res.text()).not.toContain("tenant")
  })

  it("returns 503 when the gateway service token is not configured", async () => {
    envState.GATEWAY_TO_CONSOLE_TOKEN = undefined
    const res = await GET(authorised())
    expect(res.status).toBe(503)
    expect(mockReadForGateway).not.toHaveBeenCalled()
  })

  it("returns 401 without a bearer token", async () => {
    const res = await GET(event())
    expect(res.status).toBe(401)
    expect(mockReadForGateway).not.toHaveBeenCalled()
    expect(mockGetPublicJwks).not.toHaveBeenCalled()
  })

  it("returns 401 with a wrong bearer token", async () => {
    const res = await GET(event({ authorization: `Bearer ${"x".repeat(40)}` }))
    expect(res.status).toBe(401)
    expect(mockReadForGateway).not.toHaveBeenCalled()
  })

  it("returns 401 for a browser session cookie without the service token", async () => {
    const res = await GET(event({ cookie: "__session=abc; __csrf=def" }))
    expect(res.status).toBe(401)
    expect(mockReadForGateway).not.toHaveBeenCalled()
  })

  it("rejects unexpected query parameters", async () => {
    const res = await GET(event({ authorization: `Bearer ${SERVICE_TOKEN}`, query: "?tenant=foreign" }))
    expect(res.status).toBe(400)
    expect(mockReadForGateway).not.toHaveBeenCalled()
  })

  it("returns only the console issuer in Community mode, uncached", async () => {
    const res = await GET(authorised())
    expect(res.status).toBe(200)
    expect(res.headers.get("cache-control")).toBe("no-store")
    const body = (await res.json()) as { revision: string; issuers: Array<{ kind: string; issuer?: string }> }
    expect(body.revision).toMatch(/^[0-9a-f]{64}$/)
    expect(body.issuers).toEqual([expect.objectContaining({ kind: "local", issuer: CONSOLE_URL })])
  })

  it("returns the console and the identity provider when SSO is enabled", async () => {
    mockReadForGateway.mockImplementation(async () => ({
      provider: "entra",
      adminClientId: "admin-client",
      agentClientIds: ["agent-client"],
      additionalAudiences: [],
      tenantDirectoryId: TENANT,
      domain: null,
      discoveryUrl: null,
      claimUserId: null,
      enabled: true,
    }))
    const res = await GET(authorised())
    const body = (await res.json()) as {
      issuers: Array<{ kind: string; requireAuthTime: boolean }>
    }
    expect(body.issuers.map((entry) => entry.kind)).toEqual(["local", "enterprise"])
    expect(body.issuers.map((entry) => entry.requireAuthTime)).toEqual([true, false])
    expect(JSON.stringify(body)).not.toContain("admin-client")
  })

  it("signs exactly the bytes it returns, bound to the revision", async () => {
    const res = await GET(authorised())
    const text = await res.text()
    const body = JSON.parse(text) as { revision: string }
    expect(mockSign).toHaveBeenCalledTimes(1)
    expect(mockSign.mock.calls[0]?.[0]).toEqual({ rawBody: text, version: body.revision })
    expect(res.headers.get("x-ellmgate-config-signature")).toBe(`signed.${body.revision}`)
    expect(res.headers.get("content-type")).toContain("application/json")
  })

  it("never returns an unsigned document when signing fails", async () => {
    mockSign.mockImplementationOnce(async () => {
      throw new ApiError(503, "configured deployment tenant is unavailable")
    })
    const res = await GET(authorised())
    expect(res.status).toBe(503)
    expect(res.headers.get("x-ellmgate-config-signature")).toBeNull()
    expect(await res.text()).not.toContain("revision")
  })

  it("does not sign before authenticating the gateway", async () => {
    await GET(event())
    expect(mockSign).not.toHaveBeenCalled()
  })

  it("reads the identity provider fresh on every request", async () => {
    await GET(authorised())
    await GET(authorised())
    expect(mockReadForGateway).toHaveBeenCalledTimes(2)
  })

  it("logs a warning when the identity provider cannot be trusted", async () => {
    mockReadForGateway.mockImplementation(async () => ({
      provider: "okta",
      adminClientId: "admin-client",
      agentClientIds: ["agent-client"],
      additionalAudiences: [],
      tenantDirectoryId: TENANT,
      domain: null,
      discoveryUrl: null,
      claimUserId: null,
      enabled: true,
    }))
    const res = await GET(authorised())
    expect(res.status).toBe(200)
    expect(mockWarn).toHaveBeenCalledTimes(1)
  })

  it("returns a generic 500 without internal details when the database fails", async () => {
    mockReadForGateway.mockImplementation(async () => {
      throw new Error('relation "identity_provider" does not exist at /srv/app/db.ts:12')
    })
    const res = await GET(authorised())
    expect(res.status).toBe(500)
    const text = await res.text()
    expect(text).not.toContain("identity_provider")
    expect(text).not.toContain("/srv/app")
  })

  it("keeps ApiError semantics for upstream failures", async () => {
    mockGetPublicJwks.mockImplementation(async () => {
      throw new ApiError(503, "signing keys unavailable")
    })
    const res = await GET(authorised())
    expect(res.status).toBe(503)
  })
})
