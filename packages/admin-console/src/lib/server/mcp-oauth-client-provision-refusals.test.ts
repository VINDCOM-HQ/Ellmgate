import { beforeEach, describe, expect, test } from "bun:test"
import {
  ISSUER,
  SERVER_URL,
  TENANT,
  authorizationServer,
  ensureOauthClientForPerUser,
  previewMcpOauthRegistration,
  provisionMcpOauthClient,
  provisionState,
  resetProvisionState,
} from "./mcp-oauth-client-provision.test-support"

beforeEach(resetProvisionState)

describe("provisionMcpOauthClient — a registration the provider would not complete", () => {
  const failures = ["blocked_target", "refused", "unreachable", "unreadable"] as const

  test("still writes the row, so the gateway's own registration remains the fallback", async () => {
    for (const failure of failures) {
      provisionState.inserts.length = 0
      provisionState.registrationResult = { status: "failed", failure }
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
        registration: "deferred",
      })
      expect(provisionState.inserts).toHaveLength(1)
      expect(provisionState.inserts[0]).toMatchObject({
        registrationMode: "dcr",
        clientId: "",
        clientSecretEnc: null,
        registrationAccessTokenEnc: null,
        registrationClientUri: null,
        tokenEndpointAuthMethod: "none",
      })
    }
  })

  test("reports what happened as the closed failure code, never as server text", async () => {
    for (const failure of failures) {
      provisionState.registrationResult = { status: "failed", failure }
      const result = await provisionMcpOauthClient({
        tenantId: TENANT,
        serverUrl: SERVER_URL,
        label: "Atlassian",
        createdBy: null,
      })
      expect(result).toMatchObject({ status: "linked", registration: "deferred", registrationFailure: failure })
      expect(JSON.stringify(result)).not.toContain("Gateway")
    }
  })

  test("a successful registration carries no warning at all", async () => {
    const result = await provisionMcpOauthClient({
      tenantId: TENANT,
      serverUrl: SERVER_URL,
      label: "Atlassian",
      createdBy: null,
    })
    expect(result).toMatchObject({ registration: "registered", registrationFailure: null })
  })
})

let createdByLookups = 0

describe("previewMcpOauthRegistration — what the console shows before anything is written", () => {
  test("reports the discovered issuer and the approach without writing a row", async () => {
    const preview = await previewMcpOauthRegistration({ tenantId: TENANT, serverUrl: SERVER_URL })
    expect(preview).toEqual({ issuer: ISSUER, approach: "dcr", registrationMode: "dcr", manualReason: null })
    expect(provisionState.inserts).toEqual([])
  })

  test("names the existing application when one is already registered for the issuer", async () => {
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
    const preview = await previewMcpOauthRegistration({ tenantId: TENANT, serverUrl: SERVER_URL })
    expect(preview).toMatchObject({ approach: "pre_registered", registrationMode: "pre_registered" })
  })

  test("carries the closed reason when the admin has to register the application themselves", async () => {
    provisionState.discovery = {
      ...provisionState.discovery,
      authorizationServer: authorizationServer({ registrationEndpoint: null }),
    }
    const preview = await previewMcpOauthRegistration({ tenantId: TENANT, serverUrl: SERVER_URL })
    expect(preview.approach).toBe("manual_required")
    expect(preview.manualReason).toBe("no_registration_path")
    expect(JSON.stringify(preview)).not.toContain("Register an OAuth application")
    expect(provisionState.inserts).toEqual([])
  })

  test("carries the PKCE refusal rather than pretending a mode was chosen", async () => {
    provisionState.discovery = {
      ...provisionState.discovery,
      authorizationServer: authorizationServer({ codeChallengeMethodsSupported: [] }),
    }
    const preview = await previewMcpOauthRegistration({ tenantId: TENANT, serverUrl: SERVER_URL })
    expect(preview).toMatchObject({ approach: "pkce_unsupported", registrationMode: null })
    expect(preview.manualReason).toBeNull()
    expect(JSON.stringify(preview)).not.toContain("PKCE")
    expect(provisionState.inserts).toEqual([])
  })
})

describe("ensureOauthClientForPerUser — the gate the save path calls", () => {
  const base = {
    tenantId: TENANT,
    serverUrl: SERVER_URL,
    label: "Atlassian",
    resolveCreatedBy: async () => {
      createdByLookups += 1
      return "user-row-1"
    },
  }

  test("returns the linked client untouched when the caller already supplied one", async () => {
    createdByLookups = 0
    const outcome = await ensureOauthClientForPerUser({
      ...base,
      credentialMode: "per_user_oauth",
      oauthClientId: "given",
    })
    expect(outcome).toEqual({ oauthClientId: "given", registration: "not_required", registrationFailure: null })
    expect(provisionState.discoveryCalls).toEqual([])
    expect(createdByLookups).toBe(0)
  })

  test("resolves the creating user only on the path that actually writes a row", async () => {
    createdByLookups = 0
    await ensureOauthClientForPerUser({ ...base, credentialMode: "none", oauthClientId: null })
    expect(createdByLookups).toBe(0)
    await ensureOauthClientForPerUser({ ...base, credentialMode: "per_user_oauth", oauthClientId: null })
    expect(createdByLookups).toBe(1)
    expect(provisionState.inserts[0]?.createdBy).toBe("user-row-1")
  })

  test("does nothing at all for a mode that is not per-user OAuth", async () => {
    expect(await ensureOauthClientForPerUser({ ...base, credentialMode: "none", oauthClientId: null })).toEqual({
      oauthClientId: null,
      registration: "not_required",
      registrationFailure: null,
    })
    expect(provisionState.discoveryCalls).toEqual([])
  })

  test("provisions and returns a new client when per-user OAuth arrives with none", async () => {
    const outcome = await ensureOauthClientForPerUser({
      ...base,
      credentialMode: "per_user_oauth",
      oauthClientId: null,
    })
    expect(outcome).toMatchObject({ oauthClientId: "created-oauth-client", registration: "registered" })
  })

  test("refuses with a distinct code and remedy when no registration path exists", async () => {
    provisionState.discovery = {
      ...provisionState.discovery,
      authorizationServer: authorizationServer({ registrationEndpoint: null }),
    }
    try {
      await ensureOauthClientForPerUser({ ...base, credentialMode: "per_user_oauth", oauthClientId: null })
      throw new Error("expected a refusal")
    } catch (error) {
      expect((error as { status?: number }).status).toBe(422)
      expect((error as { code?: string }).code).toBe("mcp_oauth_client_manual_required")
      expect((error as Error).message).toContain("Register an OAuth application")
    }
  })

  test("refuses with its own code when the authorisation server has no PKCE, so the reason is never guessed", async () => {
    provisionState.discovery = {
      ...provisionState.discovery,
      authorizationServer: authorizationServer({ codeChallengeMethodsSupported: [] }),
    }
    try {
      await ensureOauthClientForPerUser({ ...base, credentialMode: "per_user_oauth", oauthClientId: null })
      throw new Error("expected a refusal")
    } catch (error) {
      expect((error as { code?: string }).code).toBe("mcp_oauth_client_pkce_unsupported")
      expect((error as Error).message).toContain("PKCE")
    }
  })

  test("refuses when per-user OAuth is asked for on a server with no URL to discover", async () => {
    try {
      await ensureOauthClientForPerUser({
        ...base,
        serverUrl: null,
        credentialMode: "per_user_oauth",
        oauthClientId: null,
      })
      throw new Error("expected a refusal")
    } catch (error) {
      expect((error as { status?: number }).status).toBe(422)
      expect(provisionState.discoveryCalls).toEqual([])
    }
  })
})

describe("previewMcpOauthRegistration — the documentation link the provider hands us", () => {
  const PROVIDER_GUIDE =
    "https://docs.github.com/apps/creating-github-apps/registering-a-github-app/registering-a-github-app"

  test("hands over the provider's own guide when the admin has to create the application", async () => {
    provisionState.discovery = {
      ...provisionState.discovery,
      authorizationServer: authorizationServer({ registrationEndpoint: null, serviceDocumentation: PROVIDER_GUIDE }),
    }
    const preview = await previewMcpOauthRegistration({ tenantId: TENANT, serverUrl: SERVER_URL })
    expect(preview.approach).toBe("manual_required")
    expect(preview.providerDocumentationUrl).toBe(PROVIDER_GUIDE)
    expect(provisionState.inserts).toEqual([])
  })

  test("omits the link when the provider advertises no documentation of its own", async () => {
    provisionState.discovery = {
      ...provisionState.discovery,
      authorizationServer: authorizationServer({ registrationEndpoint: null }),
    }
    const preview = await previewMcpOauthRegistration({ tenantId: TENANT, serverUrl: SERVER_URL })
    expect(preview.approach).toBe("manual_required")
    expect(preview.providerDocumentationUrl).toBeUndefined()
  })

  test("omits the link when discovery found no authorisation server at all", async () => {
    provisionState.discovery = { ...provisionState.discovery, authorizationServer: null }
    const preview = await previewMcpOauthRegistration({ tenantId: TENANT, serverUrl: SERVER_URL })
    expect(preview.approach).toBe("manual_required")
    expect(preview.providerDocumentationUrl).toBeUndefined()
  })

  test("carries no link on an outcome that leaves the admin nothing to read", async () => {
    for (const overrides of [{}, { codeChallengeMethodsSupported: [] }]) {
      provisionState.discovery = {
        ...provisionState.discovery,
        authorizationServer: authorizationServer({ serviceDocumentation: PROVIDER_GUIDE, ...overrides }),
      }
      const preview = await previewMcpOauthRegistration({ tenantId: TENANT, serverUrl: SERVER_URL })
      expect(preview.approach).not.toBe("manual_required")
      expect(preview.providerDocumentationUrl).toBeUndefined()
    }
  })

  test("carries no link when an application for the issuer is already recorded", async () => {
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
    provisionState.discovery = {
      ...provisionState.discovery,
      authorizationServer: authorizationServer({ registrationEndpoint: null, serviceDocumentation: PROVIDER_GUIDE }),
    }
    const preview = await previewMcpOauthRegistration({ tenantId: TENANT, serverUrl: SERVER_URL })
    expect(preview.approach).toBe("pre_registered")
    expect(preview.providerDocumentationUrl).toBeUndefined()
  })

  test("refuses a documentation value that is not an HTTPS URL, wherever discovery got it", async () => {
    for (const value of [
      "javascript:alert(document.domain)",
      "data:text/html,<script>alert(1)</script>",
      "http://docs.example.com/guide",
      "not a url at all",
      "",
      null,
      undefined,
      42,
    ]) {
      provisionState.discovery = {
        ...provisionState.discovery,
        authorizationServer: authorizationServer({ registrationEndpoint: null, serviceDocumentation: value }),
      }
      const preview = await previewMcpOauthRegistration({ tenantId: TENANT, serverUrl: SERVER_URL })
      expect(preview.approach).toBe("manual_required")
      expect(preview.providerDocumentationUrl).toBeUndefined()
    }
  })
})
