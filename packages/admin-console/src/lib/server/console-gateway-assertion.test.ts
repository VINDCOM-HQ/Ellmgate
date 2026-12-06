import { beforeEach, describe, expect, it, mock } from "bun:test"

const TENANT_ID = "11111111-1111-4111-8111-111111111111"
const USER_DB_ID = "d0ae6ba9-e6a6-4d9a-a3f0-f920219be2cd"
const SERVICE_TOKEN = "console-to-gateway-service-token-0123456789abcdef"

const settings: { CONSOLE_TO_GATEWAY_TOKEN?: string } = { CONSOLE_TO_GATEWAY_TOKEN: SERVICE_TOKEN }
mock.module("#runtime-env", () => ({
  env: () => ({ ADMIN_CONSOLE_URL: "http://localhost:5000", ...settings }),
}))

const ASSERTION_KID = "ca1-assertion-key-thumbprint"
const signed: Array<{ payload: Record<string, unknown>; typ: string; kid: string; tenantId: string }> = []
const keyState = { present: true, lookups: [] as string[] }
const localIssuerSigned: string[] = []
mock.module("./local-issuer", () => ({
  signLocalJwt: async (_payload: Record<string, unknown>, typ: string) => {
    localIssuerSigned.push(typ)
    return "local-issuer-signed"
  },
}))
mock.module("./console-assertion-keys", () => ({
  ConsoleAssertionKeys: {
    signingKey: async (tenantId: string) => {
      keyState.lookups.push(tenantId)
      return keyState.present ? { kid: ASSERTION_KID, privateKey: {} as CryptoKey, tenantId } : null
    },
    hasActiveKey: async (tenantId: string) => {
      keyState.lookups.push(tenantId)
      return keyState.present
    },
    signJwt: async (
      key: { kid: string; tenantId: string },
      payload: Record<string, unknown>,
      typ: string,
    ): Promise<string> => {
      signed.push({ payload, typ, kid: key.kid, tenantId: key.tenantId })
      return `signed-${signed.length}`
    },
  },
}))

const principalCalls: string[] = []
let principalFails = false
mock.module("./gateway-chat-token", () => ({
  resolveGatewayPrincipal: async (_auth: unknown, clientId: string) => {
    principalCalls.push(clientId)
    if (principalFails) throw Object.assign(new Error("Sign in again to continue"), { status: 401 })
    return {
      issuer: "http://localhost:5000",
      subject: USER_DB_ID,
      tenantId: TENANT_ID,
      groups: ["admin"],
      email: "owner@example.com",
      clientId,
      authTime: 1_800_000_000,
      credentialVersion: 3,
    }
  },
}))

const { ConsoleGatewayAssertion, consoleAssistantGateway, consoleAssistantGatewayReady } = await import(
  "./console-gateway-assertion"
)

const auth = {
  tenantId: TENANT_ID,
  userId: "local:owner@example.com",
  email: "owner@example.com",
  roles: ["admin"],
  session: null,
}

beforeEach(() => {
  settings.CONSOLE_TO_GATEWAY_TOKEN = SERVICE_TOKEN
  signed.length = 0
  localIssuerSigned.length = 0
  keyState.present = true
  keyState.lookups.length = 0
  principalCalls.length = 0
  principalFails = false
})

describe("console assertion claims", () => {
  const principal = {
    issuer: "https://console.example.com",
    subject: USER_DB_ID,
    tenantId: TENANT_ID,
    groups: ["admin"],
    email: "owner@example.com",
    clientId: "ellmgate-console",
    authTime: 1_800_000_000,
    credentialVersion: 7,
  }

  it("names the admin, the gateway as sole audience and the exact method and path, and expires within seconds", () => {
    const claims = ConsoleGatewayAssertion.claims(
      principal,
      { method: "POST", path: "/v1/chat/completions" },
      1_800_000_100,
      "jti-1",
    )
    expect(claims).toEqual({
      iss: "https://console.example.com",
      sub: USER_DB_ID,
      tid: TENANT_ID,
      groups: ["admin"],
      email: "owner@example.com",
      auth_time: 1_800_000_000,
      aud: "ellmgate-gateway",
      client_id: "ellmgate-console",
      cv: 7,
      jti: "jti-1",
      htm: "POST",
      htp: "/v1/chat/completions",
      iat: 1_800_000_100,
      exp: 1_800_000_100 + ConsoleGatewayAssertion.TTL_SECONDS,
    })
    expect(ConsoleGatewayAssertion.TTL_SECONDS).toBeLessThanOrEqual(60)
    expect(ConsoleGatewayAssertion.TTL_SECONDS).toBeGreaterThan(0)
  })

  it("refuses a binding that is not an upper-case method and a bare absolute path", () => {
    for (const binding of [
      { method: "post", path: "/v1/chat/completions" },
      { method: "POST", path: "v1/chat/completions" },
      { method: "POST", path: "https://gw.example/v1/chat/completions" },
      { method: "POST", path: "/v1/chat/completions?x=1" },
      { method: "POST", path: "/v1/chat/completions#frag" },
      { method: "POST", path: "//evil.example/v1" },
      { method: "POST", path: "/v1/chat completions" },
      { method: "", path: "/v1/chat/completions" },
    ]) {
      expect(() => ConsoleGatewayAssertion.claims(principal, binding, 1, "jti")).toThrow()
    }
  })

  it("uses the explicit console assertion type and never the access token type", () => {
    expect(ConsoleGatewayAssertion.TYP).toBe("console-assertion+jwt")
    expect(ConsoleGatewayAssertion.HEADER).toBe("x-ellmgate-console-assertion")
  })
})

describe("console assistant gateway credentials", () => {
  it("presents the console service credential, never a token of the admin", async () => {
    const gateway = consoleAssistantGateway(auth as never)
    expect(gateway.serviceToken).toBe(SERVICE_TOKEN)
  })

  it("signs a fresh single-use assertion for every request, bound to that request", async () => {
    const gateway = consoleAssistantGateway(auth as never)
    const first = await gateway.assert({ method: "POST", path: "/v1/chat/completions" })
    const second = await gateway.assert({ method: "POST", path: "/v1/chat/completions" })
    expect(first).not.toBe(second)
    expect(signed.map((entry) => entry.typ)).toEqual(["console-assertion+jwt", "console-assertion+jwt"])
    const [a, b] = signed.map((entry) => entry.payload)
    expect(a?.jti).not.toBe(b?.jti)
    expect(String(a?.jti)).toMatch(/^[0-9a-f-]{36}$/)
    expect(a).toMatchObject({ sub: USER_DB_ID, htm: "POST", htp: "/v1/chat/completions", cv: 3 })
    expect(Number(a?.exp) - Number(a?.iat)).toBe(ConsoleGatewayAssertion.TTL_SECONDS)
  })

  it("re-checks the admin's sign-in for every assertion, as the console assistant client", async () => {
    const gateway = consoleAssistantGateway(auth as never)
    await gateway.assert({ method: "POST", path: "/v1/chat/completions" })
    await gateway.assert({ method: "POST", path: "/v1/chat/completions" })
    expect(principalCalls).toEqual(["ellmgate-console", "ellmgate-console"])
    principalFails = true
    await expect(gateway.assert({ method: "POST", path: "/v1/chat/completions" })).rejects.toMatchObject({
      status: 401,
    })
    expect(signed).toHaveLength(2)
  })

  it("answers 503 when the console has no service credential for the gateway", () => {
    settings.CONSOLE_TO_GATEWAY_TOKEN = undefined
    expect(() => consoleAssistantGateway(auth as never)).toThrow(
      expect.objectContaining({ status: 503, code: "gateway_not_configured" }),
    )
  })
})

describe("console assertion signing key separation", () => {
  it("signs with the dedicated assertion key of the admin's tenant, never the local issuer key", async () => {
    const gateway = consoleAssistantGateway(auth as never)
    await gateway.assert({ method: "POST", path: "/v1/chat/completions" })
    expect(signed.map((entry) => [entry.kid, entry.tenantId, entry.typ])).toEqual([
      [ASSERTION_KID, TENANT_ID, "console-assertion+jwt"],
    ])
    expect(localIssuerSigned).toEqual([])
  })

  it("refuses with 503 gateway_not_configured when no assertion key has been published yet", async () => {
    keyState.present = false
    const gateway = consoleAssistantGateway(auth as never)
    await expect(gateway.assert({ method: "POST", path: "/v1/chat/completions" })).rejects.toMatchObject({
      status: 503,
      code: "gateway_not_configured",
    })
    expect(signed).toEqual([])
    expect(localIssuerSigned).toEqual([])
  })

  it("reports the gateway credentials ready only with both the service credential and an assertion key", async () => {
    expect(await consoleAssistantGatewayReady(TENANT_ID)).toBe(true)
    keyState.present = false
    expect(await consoleAssistantGatewayReady(TENANT_ID)).toBe(false)
    keyState.present = true
    settings.CONSOLE_TO_GATEWAY_TOKEN = "   "
    expect(await consoleAssistantGatewayReady(TENANT_ID)).toBe(false)
    settings.CONSOLE_TO_GATEWAY_TOKEN = undefined
    keyState.lookups.length = 0
    expect(await consoleAssistantGatewayReady(TENANT_ID)).toBe(false)
    expect(keyState.lookups).toEqual([])
  })
})
