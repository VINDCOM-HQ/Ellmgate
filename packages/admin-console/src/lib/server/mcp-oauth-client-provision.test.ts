import { beforeEach, describe, expect, test } from "bun:test"
import {
  FOREIGN_TENANT,
  ISSUER,
  MANAGEMENT_URI,
  REGISTRATION_ACCESS_TOKEN,
  REGISTRATION_ENDPOINT,
  SERVER_URL,
  TENANT,
  authorizationServer,
  isPubliclyReachableHttpsUrl,
  provisionMcpOauthClient,
  provisionState,
  resetProvisionState,
  resolveGatewayOauthRedirectUri,
  selectMcpOauthRegistration,
  selectionInput,
} from "./mcp-oauth-client-provision.test-support"

beforeEach(resetProvisionState)

describe("resolveGatewayOauthRedirectUri — the broker's own callback, never an admin input", () => {
  test("is the console's GATEWAY_URL plus the broker callback path", () => {
    expect(resolveGatewayOauthRedirectUri()).toBe("https://gateway.example.com/mcp/oauth/callback")
  })

  test("tolerates a trailing slash without doubling it", () => {
    provisionState.gatewayUrl = "https://gateway.example.com/"
    expect(resolveGatewayOauthRedirectUri()).toBe("https://gateway.example.com/mcp/oauth/callback")
  })

  test("uses an internal http gateway address as given", () => {
    provisionState.gatewayUrl = "http://gateway.corp.internal:8787"
    expect(resolveGatewayOauthRedirectUri()).toBe("http://gateway.corp.internal:8787/mcp/oauth/callback")
  })

  test("has no fallback: with no GATEWAY_URL it refuses instead of inventing a callback origin", () => {
    provisionState.gatewayUrl = undefined
    expect(() => resolveGatewayOauthRedirectUri()).toThrow("GATEWAY_URL is required")
  })

  test("refuses a GATEWAY_URL that is not an origin rather than registering it", () => {
    provisionState.gatewayUrl = "https://gateway.example.com/?next=https://evil.example"
    expect(() => resolveGatewayOauthRedirectUri()).toThrow("GATEWAY_URL must be an http or https origin")
  })
})

describe("isPubliclyReachableHttpsUrl — decides whether an upstream server could fetch a document we host", () => {
  test("accepts a public https host", () => {
    expect(isPubliclyReachableHttpsUrl("https://gateway.example.com/mcp/oauth/client")).toBe(true)
  })

  test("rejects localhost, loopback, private ranges and plain http", () => {
    for (const url of [
      "https://localhost/mcp/oauth/client",
      "https://127.0.0.1/mcp/oauth/client",
      "https://10.1.2.3/mcp/oauth/client",
      "https://192.168.1.10/mcp/oauth/client",
      "https://169.254.169.254/mcp/oauth/client",
      "http://gateway.example.com/mcp/oauth/client",
      "not a url",
      null,
    ]) {
      expect(isPubliclyReachableHttpsUrl(url)).toBe(false)
    }
  })
})

describe("selectMcpOauthRegistration — the spec's four-step priority order", () => {
  test("refuses outright when the authorisation server advertises no PKCE, before any other step", () => {
    const decision = selectMcpOauthRegistration(
      selectionInput({
        codeChallengeMethodsSupported: [],
        cimdSupported: true,
        cimdDocumentUrl: "https://gw.example/c",
      }),
    )
    expect(decision.approach).toBe("pkce_unsupported")
  })

  test("refuses when PKCE is offered but only in the plain form", () => {
    const decision = selectMcpOauthRegistration(selectionInput({ codeChallengeMethodsSupported: ["plain"] }))
    expect(decision.approach).toBe("pkce_unsupported")
  })

  test("step 1 wins: an existing usable client for the issuer is reused, never duplicated", () => {
    const decision = selectMcpOauthRegistration(
      selectionInput({
        cimdSupported: true,
        cimdDocumentUrl: "https://gateway.example.com/mcp/oauth/client",
        existingClients: [
          { id: "existing-1", issuer: ISSUER, registrationMode: "pre_registered", clientId: "abc", enabled: true },
        ],
      }),
    )
    expect(decision).toMatchObject({ approach: "pre_registered", oauthClientId: "existing-1" })
  })

  test("a client for a different issuer is not reused", () => {
    const decision = selectMcpOauthRegistration(
      selectionInput({
        existingClients: [
          {
            id: "other",
            issuer: "https://elsewhere.example",
            registrationMode: "pre_registered",
            clientId: "abc",
            enabled: true,
          },
        ],
      }),
    )
    expect(decision.approach).toBe("dcr")
  })

  test("a disabled or unusable client for the issuer is not reused", () => {
    for (const existing of [
      { id: "x", issuer: ISSUER, registrationMode: "pre_registered", clientId: "abc", enabled: false },
      { id: "x", issuer: ISSUER, registrationMode: "pre_registered", clientId: "", enabled: true },
    ]) {
      expect(selectMcpOauthRegistration(selectionInput({ existingClients: [existing] })).approach).toBe("dcr")
    }
  })

  test("step 2 beats step 3: CIMD is chosen over DCR when the server advertises it and the document is public", () => {
    const decision = selectMcpOauthRegistration(
      selectionInput({ cimdSupported: true, cimdDocumentUrl: "https://gateway.example.com/mcp/oauth/client" }),
    )
    expect(decision).toMatchObject({
      approach: "cimd",
      cimdDocumentUrl: "https://gateway.example.com/mcp/oauth/client",
    })
  })

  test("CIMD is skipped when no document is hosted anywhere the authorisation server could fetch it", () => {
    expect(selectMcpOauthRegistration(selectionInput({ cimdSupported: true, cimdDocumentUrl: null })).approach).toBe(
      "dcr",
    )
    expect(
      selectMcpOauthRegistration(
        selectionInput({ cimdSupported: true, cimdDocumentUrl: "https://localhost/mcp/oauth/client" }),
      ).approach,
    ).toBe("dcr")
  })

  test("CIMD is skipped when the authorisation server does not advertise it, even with a public document", () => {
    expect(
      selectMcpOauthRegistration(
        selectionInput({ cimdSupported: false, cimdDocumentUrl: "https://gateway.example.com/mcp/oauth/client" }),
      ).approach,
    ).toBe("dcr")
  })

  test("step 3: DCR when the authorisation server offers a registration endpoint", () => {
    expect(selectMcpOauthRegistration(selectionInput()).approach).toBe("dcr")
  })

  test("step 4 is the last resort, not the first", () => {
    const decision = selectMcpOauthRegistration(selectionInput({ registrationEndpoint: null }))
    expect(decision).toMatchObject({ approach: "manual_required", reason: "no_registration_path" })
  })

  test("no discovered issuer means manual registration, flagged as a discovery failure", () => {
    const decision = selectMcpOauthRegistration(selectionInput({ issuer: null }))
    expect(decision).toMatchObject({ approach: "manual_required", reason: "discovery_failed" })
  })
})

describe("provisionMcpOauthClient — creates the row the gateway will use", () => {
  test("runs discovery against the MCP server URL itself", async () => {
    await provisionMcpOauthClient({ tenantId: TENANT, serverUrl: SERVER_URL, label: "Atlassian", createdBy: null })
    expect(provisionState.discoveryCalls[0]).toMatchObject({ mcpUrl: SERVER_URL })
  })

  test("registers the client with the provider now, so a gateway restart does not mint another one", async () => {
    const result = await provisionMcpOauthClient({
      tenantId: TENANT,
      serverUrl: SERVER_URL,
      label: "Atlassian",
      createdBy: null,
    })
    expect(result).toMatchObject({
      status: "linked",
      registrationMode: "dcr",
      created: true,
      issuer: ISSUER,
      registration: "registered",
      registrationFailure: null,
    })
    expect(provisionState.registrationCalls).toHaveLength(1)
    expect(provisionState.registrationCalls[0]).toMatchObject({
      registrationEndpoint: REGISTRATION_ENDPOINT,
      redirectUri: "https://gateway.example.com/mcp/oauth/callback",
      label: "Atlassian",
      scopes: ["read:jira-work"],
    })
    expect(provisionState.inserts).toHaveLength(1)
    expect(provisionState.inserts[0]).toMatchObject({
      tenantId: TENANT,
      issuer: ISSUER,
      registrationMode: "dcr",
      clientId: "issued-client",
      clientSecretEnc: null,
      cimdDocumentUrl: null,
      tokenEndpointAuthMethod: "none",
      redirectUri: "https://gateway.example.com/mcp/oauth/callback",
      registrationClientUri: MANAGEMENT_URI,
      enabled: true,
    })
  })

  test("seals the registration access token so the client can be reclaimed later", async () => {
    await provisionMcpOauthClient({ tenantId: TENANT, serverUrl: SERVER_URL, label: "Atlassian", createdBy: null })
    const sealed = String(provisionState.inserts[0]?.registrationAccessTokenEnc)
    expect(sealed).not.toBe(REGISTRATION_ACCESS_TOKEN)
    expect(sealed).toContain("registrationAccessToken")
    expect(JSON.stringify(provisionState.inserts[0])).not.toContain(`"${REGISTRATION_ACCESS_TOKEN}"`)
  })

  test("seals an issued client secret and records when it was stored", async () => {
    provisionState.registrationResult = {
      status: "registered",
      registration: {
        clientId: "issued-client",
        clientSecret: "issued-secret",
        tokenEndpointAuthMethod: "client_secret_post",
        registrationAccessToken: null,
        registrationClientUri: null,
      },
    }
    await provisionMcpOauthClient({ tenantId: TENANT, serverUrl: SERVER_URL, label: "Atlassian", createdBy: null })
    expect(String(provisionState.inserts[0]?.clientSecretEnc)).toContain("clientSecret")
    expect(String(provisionState.inserts[0]?.clientSecretEnc)).not.toBe("issued-secret")
    expect(provisionState.inserts[0]?.clientSecretUpdatedAt).toBeInstanceOf(Date)
    expect(provisionState.inserts[0]?.tokenEndpointAuthMethod).toBe("client_secret_post")
  })

  test("stores no management columns when the authorisation server offers no RFC 7592 lifecycle", async () => {
    provisionState.registrationResult = {
      status: "registered",
      registration: {
        clientId: "issued-client",
        clientSecret: null,
        tokenEndpointAuthMethod: "none",
        registrationAccessToken: null,
        registrationClientUri: null,
      },
    }
    await provisionMcpOauthClient({ tenantId: TENANT, serverUrl: SERVER_URL, label: "Atlassian", createdBy: null })
    expect(provisionState.inserts[0]?.registrationAccessTokenEnc).toBeNull()
    expect(provisionState.inserts[0]?.registrationClientUri).toBeNull()
  })

  test("stores no registration access token when there is no management URI to spend it at", async () => {
    provisionState.registrationResult = {
      status: "registered",
      registration: {
        clientId: "issued-client",
        clientSecret: null,
        tokenEndpointAuthMethod: "none",
        registrationAccessToken: REGISTRATION_ACCESS_TOKEN,
        registrationClientUri: null,
      },
    }
    await provisionMcpOauthClient({ tenantId: TENANT, serverUrl: SERVER_URL, label: "Atlassian", createdBy: null })
    expect(provisionState.inserts[0]?.registrationAccessTokenEnc).toBeNull()
    expect(provisionState.inserts[0]?.registrationClientUri).toBeNull()
    expect(JSON.stringify(provisionState.inserts[0])).not.toContain(REGISTRATION_ACCESS_TOKEN)
  })

  test("registers under the label the row is actually saved with, so the consent screen matches", async () => {
    provisionState.clientRows = [
      {
        id: "existing-1",
        tenantId: TENANT,
        label: "Atlassian",
        issuer: "https://elsewhere.example",
        registrationMode: "pre_registered",
        clientId: "abc",
        cimdDocumentUrl: null,
        enabled: true,
      },
    ]
    await provisionMcpOauthClient({ tenantId: TENANT, serverUrl: SERVER_URL, label: "Atlassian", createdBy: null })
    expect(provisionState.registrationCalls[0]?.label).toBe("mcp.atlassian.com")
    expect(provisionState.inserts[0]?.label).toBe("mcp.atlassian.com")
  })

  test("takes the default scopes from the protected-resource document first", async () => {
    await provisionMcpOauthClient({ tenantId: TENANT, serverUrl: SERVER_URL, label: "Atlassian", createdBy: null })
    expect(provisionState.inserts[0]?.defaultScopes).toEqual(["read:jira-work"])
  })

  test("falls back to the authorisation server's scopes when the resource advertises none", async () => {
    provisionState.discovery = {
      ...provisionState.discovery,
      prm: { authorizationServers: [ISSUER], scopesSupported: [] },
    }
    await provisionMcpOauthClient({ tenantId: TENANT, serverUrl: SERVER_URL, label: "Atlassian", createdBy: null })
    expect(provisionState.inserts[0]?.defaultScopes).toEqual(["read:me"])
  })

  test("refuses to write a row for an authorisation server that advertises no PKCE", async () => {
    provisionState.discovery = {
      ...provisionState.discovery,
      authorizationServer: authorizationServer({ codeChallengeMethodsSupported: [] }),
    }
    const result = await provisionMcpOauthClient({
      tenantId: TENANT,
      serverUrl: SERVER_URL,
      label: "Atlassian",
      createdBy: null,
    })
    expect(result.status).toBe("pkce_unsupported")
    expect(provisionState.inserts).toEqual([])
  })

  test("reuses an existing client for the issuer instead of writing a second one", async () => {
    provisionState.clientRows = [
      {
        id: "existing-1",
        tenantId: TENANT,
        issuer: ISSUER,
        registrationMode: "pre_registered",
        clientId: "abc",
        cimdDocumentUrl: null,
        enabled: true,
      },
    ]
    const result = await provisionMcpOauthClient({
      tenantId: TENANT,
      serverUrl: SERVER_URL,
      label: "Atlassian",
      createdBy: null,
    })
    expect(result).toMatchObject({ status: "linked", oauthClientId: "existing-1", created: false })
    expect(provisionState.inserts).toEqual([])
  })

  test("IDOR: another tenant's client for the same issuer is never reused", async () => {
    provisionState.clientRows = [
      {
        id: "foreign-1",
        tenantId: FOREIGN_TENANT,
        issuer: ISSUER,
        registrationMode: "pre_registered",
        clientId: "abc",
        cimdDocumentUrl: null,
        enabled: true,
      },
    ]
    const result = await provisionMcpOauthClient({
      tenantId: TENANT,
      serverUrl: SERVER_URL,
      label: "Atlassian",
      createdBy: null,
    })
    expect(result).toMatchObject({ status: "linked", created: true })
    expect(provisionState.inserts[0]?.tenantId).toBe(TENANT)
  })

  test("manual registration is the answer when discovery finds no authorisation server", async () => {
    provisionState.discovery = { prm: null, authorizationServer: null, error: "no_protected_resource_metadata" }
    const result = await provisionMcpOauthClient({
      tenantId: TENANT,
      serverUrl: SERVER_URL,
      label: "Atlassian",
      createdBy: null,
    })
    expect(result).toMatchObject({ status: "manual_required", reason: "discovery_failed" })
    expect(provisionState.inserts).toEqual([])
  })

  test.each(["gateway_not_configured", "gateway_unavailable", "invalid_response"])(
    "a %s discovery is a retryable 503, never a manual-registration verdict",
    async (error) => {
      provisionState.discovery = { prm: null, authorizationServer: null, error }
      const attempt = provisionMcpOauthClient({
        tenantId: TENANT,
        serverUrl: SERVER_URL,
        label: "Atlassian",
        createdBy: null,
      })
      await expect(attempt).rejects.toMatchObject({
        status: 503,
        code: "mcp_oauth_discovery_unavailable",
        retryAfterSeconds: 30,
      })
      expect(provisionState.inserts).toEqual([])
    },
  )

  test("manual registration is the answer when the server offers neither CIMD nor DCR", async () => {
    provisionState.discovery = {
      ...provisionState.discovery,
      authorizationServer: authorizationServer({ registrationEndpoint: null }),
    }
    const result = await provisionMcpOauthClient({
      tenantId: TENANT,
      serverUrl: SERVER_URL,
      label: "Atlassian",
      createdBy: null,
    })
    expect(result).toMatchObject({ status: "manual_required", reason: "no_registration_path" })
    expect(provisionState.inserts).toEqual([])
  })

  test("does not select CIMD on a deployment whose gateway is not publicly reachable", async () => {
    provisionState.gatewayUrl = "https://localhost"
    provisionState.discovery = {
      ...provisionState.discovery,
      authorizationServer: authorizationServer({ cimdSupported: true }),
    }
    const result = await provisionMcpOauthClient({
      tenantId: TENANT,
      serverUrl: SERVER_URL,
      label: "Atlassian",
      createdBy: null,
    })
    expect(result).toMatchObject({ registrationMode: "dcr" })
  })

  test("never writes a client secret, in any mode it provisions", async () => {
    await provisionMcpOauthClient({ tenantId: TENANT, serverUrl: SERVER_URL, label: "Atlassian", createdBy: null })
    expect(provisionState.inserts[0]?.clientSecretEnc).toBeNull()
    expect(JSON.stringify(provisionState.inserts[0])).not.toContain('clientSecret"')
  })

  test("registers nothing when an existing client for the issuer is reused", async () => {
    provisionState.clientRows = [
      {
        id: "existing-1",
        tenantId: TENANT,
        issuer: ISSUER,
        registrationMode: "pre_registered",
        clientId: "abc",
        cimdDocumentUrl: null,
        enabled: true,
      },
    ]
    const result = await provisionMcpOauthClient({
      tenantId: TENANT,
      serverUrl: SERVER_URL,
      label: "Atlassian",
      createdBy: null,
    })
    expect(provisionState.registrationCalls).toEqual([])
    expect(result).toMatchObject({ registration: "not_required" })
  })

  test("registers nothing when the authorisation server cannot be used at all", async () => {
    provisionState.discovery = {
      ...provisionState.discovery,
      authorizationServer: authorizationServer({ codeChallengeMethodsSupported: [] }),
    }
    await provisionMcpOauthClient({ tenantId: TENANT, serverUrl: SERVER_URL, label: "Atlassian", createdBy: null })
    expect(provisionState.registrationCalls).toEqual([])
  })

  test("labels the row after the server it was registered for", async () => {
    await provisionMcpOauthClient({ tenantId: TENANT, serverUrl: SERVER_URL, label: "Atlassian", createdBy: null })
    expect(provisionState.inserts[0]?.label).toBe("Atlassian")
  })

  test("falls back to the issuer host when the tenant already used that name", async () => {
    provisionState.clientRows = [
      {
        id: "existing-1",
        tenantId: TENANT,
        label: "Atlassian",
        issuer: "https://elsewhere.example",
        registrationMode: "pre_registered",
        clientId: "abc",
        cimdDocumentUrl: null,
        enabled: true,
      },
    ]
    await provisionMcpOauthClient({ tenantId: TENANT, serverUrl: SERVER_URL, label: "Atlassian", createdBy: null })
    expect(provisionState.inserts[0]?.label).toBe("mcp.atlassian.com")
  })

  test("numbers the label rather than colliding when both names are taken", async () => {
    provisionState.clientRows = ["Atlassian", "mcp.atlassian.com"].map((label, index) => ({
      id: `existing-${index}`,
      tenantId: TENANT,
      label,
      issuer: "https://elsewhere.example",
      registrationMode: "pre_registered",
      clientId: "abc",
      cimdDocumentUrl: null,
      enabled: true,
    }))
    await provisionMcpOauthClient({ tenantId: TENANT, serverUrl: SERVER_URL, label: "Atlassian", createdBy: null })
    expect(provisionState.inserts[0]?.label).toBe("Atlassian (2)")
  })
})
