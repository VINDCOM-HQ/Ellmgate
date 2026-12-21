import { describe, expect, it, mock } from "bun:test"
import { credentialUrl } from "@vindcom/platform-core/testing/credential-fixtures"
import { buildTrustedIssuers, TrustedIssuersResponse } from "./gateway-trusted-issuers"
import { isIdentityProviderActive, type GatewayIdentityProvider } from "./identity-provider-types"

const LOCAL_ISSUER = "https://console.example.com"
const TENANT = "11111111-2222-4333-8444-555555555555"

const PUBLIC_KEY = { kty: "RSA", n: "modulus-a", e: "AQAB", alg: "RS256", use: "sig", kid: "kid-a" }

function entra(overrides: Partial<GatewayIdentityProvider> = {}): GatewayIdentityProvider {
  return {
    provider: "entra",
    adminClientId: "admin-client",
    agentClientIds: ["agent-client"],
    additionalAudiences: ["webui-client"],
    tenantDirectoryId: TENANT,
    domain: null,
    discoveryUrl: null,
    claimUserId: null,
    enabled: true,
    ...overrides,
  }
}

function build(
  identityProvider: GatewayIdentityProvider | null,
  keys: unknown[] = [PUBLIC_KEY],
  absoluteTimeoutHours: number | null = 24,
  idpSuppliesAuthTime = false,
) {
  return buildTrustedIssuers({
    localIssuer: LOCAL_ISSUER,
    localJwks: { keys },
    identityProvider,
    absoluteTimeoutHours,
    idpSuppliesAuthTime,
    warn: () => {},
  })
}

function enterpriseRequirement(idpSuppliesAuthTime: boolean) {
  return build(entra(), [PUBLIC_KEY], 24, idpSuppliesAuthTime).issuers.find((entry) => entry.kind === "enterprise")
    ?.requireAuthTime
}

function enterpriseEntry(identityProvider: GatewayIdentityProvider) {
  return build(identityProvider).issuers.find((entry) => entry.kind === "enterprise")
}

describe("buildTrustedIssuers — local issuer", () => {
  it("trusts only the console when no identity provider exists", () => {
    const result = build(null)
    expect(result.issuers).toHaveLength(1)
    expect(result.issuers[0]).toMatchObject({
      kind: "local",
      issuer: LOCAL_ISSUER,
      audiences: ["ellmgate-gateway"],
      tenantClaim: "tid",
      tenantDirectoryId: null,
      userIdClaim: null,
      allowedClientIds: null,
    })
  })

  it("trusts only the console when the identity provider is disabled", () => {
    const result = build(entra({ enabled: false }))
    expect(result.issuers.map((entry) => entry.kind)).toEqual(["local"])
    expect(result.issuers[0]).toMatchObject({ allowedClientIds: null })
  })

  it("uses the console URL exactly as the issuer, matching what the console signs", () => {
    const result = buildTrustedIssuers({
      localIssuer: "http://localhost:5000",
      localJwks: { keys: [PUBLIC_KEY] },
      identityProvider: null,
      absoluteTimeoutHours: 24,
      idpSuppliesAuthTime: false,
      warn: () => {},
    })
    expect(result.issuers[0]?.issuer).toBe("http://localhost:5000")
  })

  it("inlines only the public members of the signing keys", () => {
    const leaky = { ...PUBLIC_KEY, d: "private", p: "p", q: "q", dp: "dp", dq: "dq", qi: "qi", ext: true }
    const result = build(null, [leaky])
    const local = result.issuers[0]
    expect(local?.kind).toBe("local")
    const keys = local?.kind === "local" ? local.jwks.keys : []
    expect(keys).toEqual([PUBLIC_KEY])
    expect(JSON.stringify(result)).not.toContain("private")
  })

  it("drops keys that are not complete RSA signing keys", () => {
    const result = build(null, [PUBLIC_KEY, { kid: "no-modulus", alg: "RS256", use: "sig" }])
    const local = result.issuers[0]
    expect(local?.kind === "local" ? local.jwks.keys.map((key) => key.kid) : []).toEqual(["kid-a"])
  })

  it("restricts console tokens to the console's own clients once SSO is enabled", () => {
    const local = build(entra()).issuers.find((entry) => entry.kind === "local")
    expect(local).toMatchObject({ allowedClientIds: ["ellmgate-console", "ellmgate-console-chat"] })
  })

  it("keeps the console restriction when SSO is enabled but the enterprise entry cannot be built", () => {
    const result = build(entra({ tenantDirectoryId: null }))
    expect(result.issuers.map((entry) => entry.kind)).toEqual(["local"])
    expect(result.issuers[0]).toMatchObject({ allowedClientIds: ["ellmgate-console", "ellmgate-console-chat"] })
  })
})

describe("buildTrustedIssuers — enterprise issuer", () => {
  it("adds the identity provider when SSO is enabled", () => {
    expect(enterpriseEntry(entra())).toEqual({
      kind: "enterprise",
      provider: "entra",
      discoveryUrl: `https://login.microsoftonline.com/${TENANT}/v2.0/.well-known/openid-configuration`,
      audiences: ["agent-client", "webui-client"],
      tenantDirectoryId: TENANT,
      tenantClaim: "tid",
      userIdClaim: null,
      requiredClaims: {},
      requireAuthTime: false,
    })
  })

  it("never accepts the admin console's own client id as an audience", () => {
    expect(enterpriseEntry(entra())?.audiences).not.toContain("admin-client")
  })

  it("deduplicates, trims and sorts audiences", () => {
    const entry = enterpriseEntry(
      entra({ agentClientIds: [" zeta ", "alpha", ""], additionalAudiences: ["alpha", "mid"] }),
    )
    expect(entry?.audiences).toEqual(["alpha", "mid", "zeta"])
  })

  it("omits the enterprise entry and warns when no audience is configured", () => {
    const warn = mock(() => {})
    const result = buildTrustedIssuers({
      localIssuer: LOCAL_ISSUER,
      localJwks: { keys: [PUBLIC_KEY] },
      identityProvider: entra({ agentClientIds: [], additionalAudiences: [] }),
      absoluteTimeoutHours: 24,
      idpSuppliesAuthTime: false,
      warn,
    })
    expect(result.issuers.map((entry) => entry.kind)).toEqual(["local"])
    expect(warn).toHaveBeenCalledTimes(1)
  })

  it("omits the enterprise entry and warns when the discovery URL cannot be derived", () => {
    const warn = mock(() => {})
    const result = buildTrustedIssuers({
      localIssuer: LOCAL_ISSUER,
      localJwks: { keys: [PUBLIC_KEY] },
      identityProvider: entra({ provider: "okta", domain: null, discoveryUrl: null }),
      absoluteTimeoutHours: 24,
      idpSuppliesAuthTime: false,
      warn,
    })
    expect(result.issuers.map((entry) => entry.kind)).toEqual(["local"])
    expect(warn).toHaveBeenCalledTimes(1)
  })

  it("omits the enterprise entry when no tenant directory id is pinned", () => {
    expect(
      build(entra({ provider: "okta", domain: "idp.example.com", tenantDirectoryId: null })).issuers.map((e) => e.kind),
    ).toEqual(["local"])
  })

  it("omits the enterprise entry when the tenant directory id is not a UUID", () => {
    const result = build(entra({ provider: "okta", domain: "idp.example.com", tenantDirectoryId: "not-a-uuid" }))
    expect(result.issuers.map((entry) => entry.kind)).toEqual(["local"])
  })

  it("derives Okta discovery from the domain and carries the user id claim", () => {
    const entry = enterpriseEntry(
      entra({ provider: "okta", tenantDirectoryId: TENANT, domain: "acme.okta.com", claimUserId: "uid" }),
    )
    expect(entry?.discoveryUrl).toBe("https://acme.okta.com/.well-known/openid-configuration")
    expect(entry?.userIdClaim).toBe("uid")
  })

  it("uses the configured discovery URL for generic OIDC", () => {
    const entry = enterpriseEntry(
      entra({ provider: "oidc", discoveryUrl: "https://sso.example.com/.well-known/openid-configuration" }),
    )
    expect(entry?.discoveryUrl).toBe("https://sso.example.com/.well-known/openid-configuration")
  })

  it("never exposes the admin client id or secret", () => {
    const serialised = JSON.stringify(build(entra()))
    expect(serialised).not.toContain("admin-client")
    expect(serialised).not.toContain("secret")
  })
})

describe("buildTrustedIssuers — hardening", () => {
  function warned(identityProvider: GatewayIdentityProvider) {
    const warn = mock(() => {})
    const result = buildTrustedIssuers({
      localIssuer: LOCAL_ISSUER,
      localJwks: { keys: [PUBLIC_KEY] },
      identityProvider,
      absoluteTimeoutHours: 24,
      idpSuppliesAuthTime: false,
      warn,
    })
    return { kinds: result.issuers.map((entry) => entry.kind), warn }
  }

  it("never trusts Google tokens directly: Google sign-ins reach the gateway as exchanged console tokens", () => {
    const result = build(entra({ provider: "google", domain: "acme.com", agentClientIds: [" agent-client "] }))
    expect(result.issuers.map((entry) => entry.kind)).toEqual(["local"])
    expect(result.issuers[0]).toMatchObject({
      allowedClientIds: ["agent-client", "ellmgate-console", "ellmgate-console-chat"],
      requireAuthTime: true,
    })
  })

  it("accepts the Google Workspace WebUI client on the console issuer, which issues its exchanged tokens", () => {
    const google = { provider: "google", domain: "acme.com", agentClientIds: ["agent-client"], additionalAudiences: [] }
    expect(build(entra({ ...google, webuiClientId: " webui-spa " })).issuers[0]).toMatchObject({
      allowedClientIds: ["agent-client", "ellmgate-console", "ellmgate-console-chat", "webui-spa"],
    })
    expect(build(entra({ ...google, webuiClientId: "agent-client" })).issuers[0]).toMatchObject({
      allowedClientIds: ["agent-client", "ellmgate-console", "ellmgate-console-chat"],
    })
    expect(build(entra({ webuiClientId: "webui-spa" })).issuers[0]).toMatchObject({
      allowedClientIds: ["ellmgate-console", "ellmgate-console-chat"],
    })
  })

  it("requires no extra claims for other providers", () => {
    expect(enterpriseEntry(entra())?.requiredClaims).toEqual({})
  })

  for (const discoveryUrl of [
    "http://sso.example.com/.well-known/openid-configuration",
    credentialUrl({
      scheme: "https",
      user: "user",
      password: "pass",
      host: "sso.example.com",
      path: "/.well-known/openid-configuration",
    }),
    "https://login.okta.com@evil.example.com/.well-known/openid-configuration",
    "https://evil.example.com/x?/.well-known/openid-configuration",
    "https://evil.example.com/x#/.well-known/openid-configuration",
    "https://sso.example.com/somewhere-else",
    "file:///etc/passwd",
    "javascript:alert(1)",
    "not a url",
  ]) {
    it(`refuses an unsafe discovery URL: ${discoveryUrl}`, () => {
      const { kinds, warn } = warned(entra({ provider: "oidc", discoveryUrl }))
      expect(kinds).toEqual(["local"])
      expect(warn).toHaveBeenCalledTimes(1)
    })
  }

  it("refuses a domain that smuggles user-info or a query into the discovery URL", () => {
    for (const domain of ["login.okta.com@evil.example.com", "evil.example.com/x?"]) {
      expect(warned(entra({ provider: "okta", domain })).kinds).toEqual(["local"])
    }
  })

  it("allows plain http discovery only on loopback for local development", () => {
    const previous = process.env.ELLMGATE_ENV
    const node = process.env.NODE_ENV
    process.env.ELLMGATE_ENV = "development"
    process.env.NODE_ENV = "development"
    try {
      const entry = enterpriseEntry(
        entra({
          provider: "keycloak",
          domain: null,
          discoveryUrl: "http://localhost:8080/realms/dev/.well-known/openid-configuration",
        }),
      )
      expect(entry?.discoveryUrl).toBe("http://localhost:8080/realms/dev/.well-known/openid-configuration")
    } finally {
      if (previous === undefined) delete process.env.ELLMGATE_ENV
      else process.env.ELLMGATE_ENV = previous
      if (node === undefined) delete process.env.NODE_ENV
      else process.env.NODE_ENV = node
    }
  })

  it("drops the admin console's client id even when it is listed as an audience", () => {
    const { warn } = warned(
      entra({ agentClientIds: ["agent-client", "admin-client"], additionalAudiences: [" admin-client "] }),
    )
    expect(enterpriseEntry(entra({ agentClientIds: ["agent-client", "admin-client"] }))?.audiences).toEqual([
      "agent-client",
      "webui-client",
    ])
    expect(warn).toHaveBeenCalledTimes(1)
  })

  it("omits the enterprise entry when the admin client id is the only audience", () => {
    expect(warned(entra({ agentClientIds: ["admin-client"], additionalAudiences: [] })).kinds).toEqual(["local"])
  })

  for (const claimUserId of ["email", "UPN", "preferred_username", "name"]) {
    it(`refuses the mutable claim ${claimUserId} as the user id`, () => {
      const { kinds, warn } = warned(entra({ claimUserId }))
      expect(kinds).toEqual(["local"])
      expect(warn).toHaveBeenCalledTimes(1)
    })
  }

  it("normalises provider casing and surrounding whitespace", () => {
    const entry = enterpriseEntry(entra({ provider: " Entra ", tenantDirectoryId: ` ${TENANT} `, claimUserId: "  " }))
    expect(entry?.provider).toBe("entra")
    expect(entry?.tenantDirectoryId).toBe(TENANT)
    expect(entry?.userIdClaim).toBeNull()
  })

  it("refuses an unknown provider", () => {
    expect(warned(entra({ provider: "acme" })).kinds).toEqual(["local"])
  })

  it("survives null and malformed key rows and removes duplicate key ids", () => {
    const result = build(null, [null, 42, "text", PUBLIC_KEY, { ...PUBLIC_KEY, n: "other" }])
    const local = result.issuers[0]
    expect(local?.kind === "local" ? local.jwks.keys : []).toEqual([PUBLIC_KEY])
  })

  it("fails closed rather than publishing an empty key set", () => {
    expect(() => build(null, [null, { kid: "broken" }])).toThrow()
  })
})

describe("isIdentityProviderActive", () => {
  it("requires enabled, a provider and an admin client id", () => {
    expect(isIdentityProviderActive(null)).toBe(false)
    expect(isIdentityProviderActive(entra())).toBe(true)
    expect(isIdentityProviderActive(entra({ enabled: false }))).toBe(false)
    expect(isIdentityProviderActive(entra({ provider: "  " }))).toBe(false)
    expect(isIdentityProviderActive(entra({ adminClientId: " " }))).toBe(false)
  })
})

describe("buildTrustedIssuers — revision", () => {
  it("changes when only the console client restriction changes", () => {
    expect(build(null).revision).not.toBe(build(entra({ tenantDirectoryId: null })).revision)
  })

  it("is a sha-256 hex digest", () => {
    expect(build(entra()).revision).toMatch(/^[0-9a-f]{64}$/)
  })

  it("is stable for identical state regardless of input ordering", () => {
    const first = build(entra({ agentClientIds: ["a", "b"] }), [PUBLIC_KEY, { ...PUBLIC_KEY, kid: "kid-b" }])
    const second = build(entra({ agentClientIds: ["b", "a"] }), [{ ...PUBLIC_KEY, kid: "kid-b" }, PUBLIC_KEY])
    expect(first.revision).toBe(second.revision)
  })

  it("changes when an audience changes", () => {
    expect(build(entra()).revision).not.toBe(build(entra({ additionalAudiences: ["other"] })).revision)
  })

  it("changes when the console signing key changes", () => {
    expect(build(null).revision).not.toBe(build(null, [{ ...PUBLIC_KEY, kid: "kid-rotated" }]).revision)
  })

  it("changes when SSO is switched on", () => {
    expect(build(null).revision).not.toBe(build(entra()).revision)
  })
})

describe("TrustedIssuersResponse", () => {
  it("accepts what the builder produces in both modes", () => {
    expect(TrustedIssuersResponse.safeParse(build(null)).success).toBe(true)
    expect(TrustedIssuersResponse.safeParse(build(entra())).success).toBe(true)
  })

  it("rejects a private key member smuggled into the wire format", () => {
    const tampered = structuredClone(build(null)) as { issuers: Array<{ jwks?: { keys: object[] } }> }
    const firstKey = tampered.issuers[0]?.jwks?.keys[0] as Record<string, unknown>
    firstKey.d = "private"
    expect(TrustedIssuersResponse.safeParse(tampered).success).toBe(false)
  })

  it("rejects a response with no issuers", () => {
    expect(TrustedIssuersResponse.safeParse({ revision: "0".repeat(64), issuers: [] }).success).toBe(false)
  })
})

describe("buildTrustedIssuers — session policy", () => {
  it("carries the deployment's agent absolute timeout to the gateway", () => {
    expect(build(null, [PUBLIC_KEY], 8).sessionPolicy.absoluteTimeoutHours).toBe(8)
  })

  it("carries an explicit zero so the gateway disables the absolute timeout only when configured", () => {
    expect(build(null, [PUBLIC_KEY], 0).sessionPolicy.absoluteTimeoutHours).toBe(0)
  })

  it("sends the 24 hour default before a deployment tenant exists", () => {
    expect(build(null, [PUBLIC_KEY], null).sessionPolicy.absoluteTimeoutHours).toBe(24)
  })

  it("always requires auth_time from the console's own issuer, which issues it on every token", () => {
    for (const idpSuppliesAuthTime of [true, false]) {
      for (const result of [
        build(null, [PUBLIC_KEY], 24, idpSuppliesAuthTime),
        build(entra(), [PUBLIC_KEY], 24, idpSuppliesAuthTime),
      ]) {
        expect(result.issuers.find((entry) => entry.kind === "local")?.requireAuthTime).toBe(true)
      }
    }
  })

  it("requires auth_time from the enterprise identity provider only when the deployment observed idp_auth_time", () => {
    expect(enterpriseRequirement(true)).toBe(true)
    expect(enterpriseRequirement(false)).toBe(false)
  })

  it("changes the revision when only the identity provider assurance changes", () => {
    expect(build(entra(), [PUBLIC_KEY], 24, true).revision).not.toBe(build(entra(), [PUBLIC_KEY], 24, false).revision)
  })

  it("keeps the session policy to the absolute timeout", () => {
    expect(build(entra(), [PUBLIC_KEY], 24, true).sessionPolicy).toEqual({ absoluteTimeoutHours: 24 })
  })

  it("rejects an issuer whose auth_time requirement is not a boolean", () => {
    const tampered = structuredClone(build(null)) as { issuers: Array<Record<string, unknown>> }
    for (const value of ["true", null, 1, undefined]) {
      const issuers = tampered.issuers.map((entry) => ({ ...entry, requireAuthTime: value }))
      expect(TrustedIssuersResponse.safeParse({ ...tampered, issuers }).success).toBe(false)
    }
  })

  it("never disables the timeout for a stored value outside the contract", () => {
    for (const stored of [-1, 721, 1.5, Number.NaN]) {
      const warn = mock((_message: string, _fields: Record<string, string>) => {})
      const result = buildTrustedIssuers({
        localIssuer: LOCAL_ISSUER,
        localJwks: { keys: [PUBLIC_KEY] },
        identityProvider: null,
        absoluteTimeoutHours: stored,
        idpSuppliesAuthTime: false,
        warn,
      })
      expect(result.sessionPolicy.absoluteTimeoutHours).toBe(24)
      expect(warn).toHaveBeenCalledTimes(1)
    }
  })

  it("changes the revision when only the absolute timeout changes", () => {
    expect(build(null, [PUBLIC_KEY], 24).revision).not.toBe(build(null, [PUBLIC_KEY], 8).revision)
    expect(build(null, [PUBLIC_KEY], 24).revision).not.toBe(build(null, [PUBLIC_KEY], 0).revision)
  })

  it("rejects a session policy the gateway would refuse", () => {
    const base = build(null)
    for (const policy of [
      { absoluteTimeoutHours: 721 },
      { absoluteTimeoutHours: 8, idle_timeout_minutes: 30 },
      { absoluteTimeoutHours: 8, requireAuthTime: true },
      {},
    ]) {
      expect(TrustedIssuersResponse.safeParse({ ...base, sessionPolicy: policy }).success).toBe(false)
    }
  })
})

describe("buildTrustedIssuers — console assertion keys", () => {
  const ASSERTION_KEY = {
    kty: "RSA",
    n: "assertion-modulus",
    e: "AQAB",
    alg: "RS256",
    use: "sig",
    kid: "ca1-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
  }

  function withAssertionKeys(keys: readonly unknown[], warnings: string[] = []) {
    return buildTrustedIssuers({
      localIssuer: LOCAL_ISSUER,
      localJwks: { keys: [PUBLIC_KEY] },
      consoleAssertionKeys: keys,
      identityProvider: null,
      absoluteTimeoutHours: 24,
      idpSuppliesAuthTime: false,
      warn: (message) => {
        warnings.push(message)
      },
    })
  }

  it("publishes the assertion keys in their own member and never in the local issuer keys", () => {
    const result = withAssertionKeys([ASSERTION_KEY])
    expect(result.consoleAssertionKeys).toEqual({ keys: [ASSERTION_KEY] })
    const local = result.issuers.find((entry) => entry.kind === "local")
    expect(local?.jwks.keys.map((key) => key.kid)).toEqual(["kid-a"])
    expect(TrustedIssuersResponse.safeParse(result).success).toBe(true)
  })

  it("omits the member when the console has no assertion key yet", () => {
    expect(withAssertionKeys([])).not.toHaveProperty("consoleAssertionKeys")
    expect(build(null)).not.toHaveProperty("consoleAssertionKeys")
  })

  it("refuses an assertion key whose kid lacks the assertion prefix or repeats a local issuer kid", () => {
    const warnings: string[] = []
    const result = withAssertionKeys(
      [ASSERTION_KEY, { ...ASSERTION_KEY, kid: "kid-a" }, { ...ASSERTION_KEY, kid: "plain-kid" }],
      warnings,
    )
    expect(result.consoleAssertionKeys?.keys.map((key) => key.kid)).toEqual([ASSERTION_KEY.kid])
    expect(warnings.filter((message) => message.includes("assertion"))).toHaveLength(2)
  })

  it("covers the assertion keys with the revision", () => {
    const first = withAssertionKeys([ASSERTION_KEY]).revision
    const rotated = withAssertionKeys([{ ...ASSERTION_KEY, n: "rotated-modulus" }]).revision
    expect(first).not.toBe(rotated)
    expect(first).not.toBe(withAssertionKeys([]).revision)
  })

  it("rejects a private key member smuggled into an assertion key on the wire", () => {
    const result = withAssertionKeys([ASSERTION_KEY])
    const tampered = { ...result, consoleAssertionKeys: { keys: [{ ...ASSERTION_KEY, d: "private" }] } }
    expect(TrustedIssuersResponse.safeParse(tampered).success).toBe(false)
  })
})

describe("buildTrustedIssuers — logging", () => {
  function withLogging(logging: { level: "error" | "warn" | "info" | "debug" } | undefined) {
    return buildTrustedIssuers({
      localIssuer: LOCAL_ISSUER,
      localJwks: { keys: [PUBLIC_KEY] },
      identityProvider: null,
      absoluteTimeoutHours: 24,
      idpSuppliesAuthTime: false,
      logging,
      warn: () => {},
    })
  }

  it("omits the member when no log level is configured, so an older gateway still accepts the document", () => {
    expect(withLogging(undefined)).not.toHaveProperty("logging")
    expect(withLogging(undefined).revision).toBe(build(null).revision)
  })

  it("carries only the gateway level and stays within the document contract", () => {
    const result = withLogging({ level: "debug" })
    expect(result.logging).toEqual({ level: "debug" })
    expect(TrustedIssuersResponse.safeParse(result).success).toBe(true)
  })

  it("covers the level with the revision", () => {
    const unset = withLogging(undefined).revision
    const debug = withLogging({ level: "debug" }).revision
    expect(debug).not.toBe(unset)
    expect(debug).not.toBe(withLogging({ level: "warn" }).revision)
    expect(debug).toBe(withLogging({ level: "debug" }).revision)
  })

  it("refuses trace or extra members on the wire", () => {
    const result = withLogging({ level: "info" })
    expect(TrustedIssuersResponse.safeParse({ ...result, logging: { level: "trace" } }).success).toBe(false)
    expect(TrustedIssuersResponse.safeParse({ ...result, logging: { level: "info", components: {} } }).success).toBe(
      false,
    )
  })
})
