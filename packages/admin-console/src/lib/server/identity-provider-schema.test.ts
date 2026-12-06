import { describe, expect, it } from "bun:test"
import { credentialUrl } from "@vindcom/platform-core/testing/credential-fixtures"
import { IdentityProviderInput } from "./identity-provider-schema"

const TENANT = "11111111-2222-4333-8444-555555555555"

const ENTRA = {
  provider: "entra",
  adminClientId: "admin-client",
  agentClientIds: ["agent-client"],
  tenantDirectoryId: TENANT,
  enabled: true,
}

function issues(input: Record<string, unknown>): string[] {
  const result = IdentityProviderInput.safeParse(input)
  return result.success ? [] : result.error.issues.map((issue) => issue.path.join("."))
}

describe("IdentityProviderInput", () => {
  it("accepts a complete Entra configuration", () => {
    expect(issues(ENTRA)).toEqual([])
  })

  it("lets an incomplete configuration be saved while SSO is disabled", () => {
    expect(issues({ provider: "okta", adminClientId: "admin-client", enabled: false })).toEqual([])
  })

  it("requires a UUID tenant directory id once enabled", () => {
    expect(issues({ ...ENTRA, tenantDirectoryId: undefined })).toEqual(["tenantDirectoryId"])
    expect(issues({ ...ENTRA, tenantDirectoryId: "common" })).toEqual(["tenantDirectoryId"])
    expect(issues({ ...ENTRA, provider: "okta", domain: "acme.okta.com", tenantDirectoryId: "" })).toEqual([
      "tenantDirectoryId",
    ])
  })

  it("requires a domain or discovery URL for Okta, Auth0 and Keycloak", () => {
    for (const provider of ["okta", "auth0", "keycloak"]) {
      expect(issues({ ...ENTRA, provider })).toEqual(["domain"])
      expect(issues({ ...ENTRA, provider, domain: "idp.example.com" })).toEqual([])
      expect(
        issues({ ...ENTRA, provider, discoveryUrl: "https://idp.example.com/.well-known/openid-configuration" }),
      ).toEqual([])
    }
  })

  it("requires a discovery URL for generic OIDC", () => {
    expect(issues({ ...ENTRA, provider: "oidc" })).toEqual(["discoveryUrl"])
  })

  it("requires the Workspace hosted domain for Google", () => {
    expect(issues({ ...ENTRA, provider: "google" })).toEqual(["domain"])
    expect(issues({ ...ENTRA, provider: "google", domain: "acme.com" })).toEqual([])
  })

  it("accepts a Keycloak realm path and a pasted scheme in the domain", () => {
    expect(issues({ ...ENTRA, provider: "keycloak", domain: "sso.example.com/realms/acme" })).toEqual([])
    expect(issues({ ...ENTRA, provider: "okta", domain: "https://acme.okta.com/" })).toEqual([])
  })

  for (const domain of [
    "login.okta.com@evil.example.com",
    "evil.example.com/x?",
    "evil.example.com#x",
    "acme.okta.com/../admin",
    "acme okta.com",
    "acme.okta.com\r\nX: y",
  ]) {
    it(`rejects an unsafe domain: ${JSON.stringify(domain)}`, () => {
      expect(issues({ ...ENTRA, provider: "okta", domain, enabled: false })).toContain("domain")
    })
  }

  for (const discoveryUrl of [
    "http://idp.example.com/.well-known/openid-configuration",
    credentialUrl({
      scheme: "https",
      user: "user",
      password: "pass",
      host: "idp.example.com",
      path: "/.well-known/openid-configuration",
    }),
    "https://idp.example.com/x?/.well-known/openid-configuration",
    "https://idp.example.com/authorize",
  ]) {
    it(`rejects an unsafe discovery URL: ${discoveryUrl}`, () => {
      expect(issues({ ...ENTRA, provider: "oidc", discoveryUrl, enabled: false })).toContain("discoveryUrl")
    })
  }

  it("allows an empty discovery URL to clear the field", () => {
    expect(issues({ ...ENTRA, discoveryUrl: "" })).toEqual([])
  })

  it("requires at least one agent client id or additional audience once enabled", () => {
    expect(issues({ ...ENTRA, agentClientIds: [], additionalAudiences: [] })).toEqual(["agentClientIds"])
    expect(issues({ ...ENTRA, agentClientIds: [], additionalAudiences: ["api://ellmgate"] })).toEqual([])
  })

  it("refuses the admin console's own client id as a gateway audience", () => {
    expect(issues({ ...ENTRA, agentClientIds: ["agent-client", "admin-client"] })).toEqual(["agentClientIds"])
    expect(issues({ ...ENTRA, additionalAudiences: [" admin-client "] })).toEqual(["additionalAudiences"])
  })

  for (const claimUserId of ["email", "UPN", "preferred_username"]) {
    it(`refuses the mutable user id claim ${claimUserId}`, () => {
      expect(issues({ ...ENTRA, claimUserId, enabled: false })).toEqual(["claimUserId"])
    })
  }

  it("accepts an immutable user id claim", () => {
    expect(issues({ ...ENTRA, claimUserId: "oid" })).toEqual([])
  })

  it("rejects claim names that are not plain identifiers", () => {
    expect(issues({ ...ENTRA, claimUserId: "a b", enabled: false })).toEqual(["claimUserId"])
  })
})

describe("IdentityProviderInput — WebUI client id", () => {
  it("accepts a dedicated WebUI client id distinct from every agent and native client", () => {
    const parsed = IdentityProviderInput.safeParse({ ...ENTRA, webuiClientId: " webui-spa " })
    expect(parsed.success).toBe(true)
    expect(parsed.success && parsed.data.webuiClientId).toBe("webui-spa")
  })

  it("accepts a WebUI client secret only with a WebUI client id", () => {
    expect(issues({ ...ENTRA, webuiClientId: "webui-spa", webuiClientSecret: "s" })).toEqual([])
    expect(issues({ ...ENTRA, webuiClientSecret: "s" })).toEqual(["webuiClientSecret"])
    expect(issues({ ...ENTRA, webuiClientSecret: "" })).toEqual([])
    expect(issues({ ...ENTRA, webuiClientId: "webui-spa", webuiClientSecret: "x".repeat(2049) })).toEqual([
      "webuiClientSecret",
    ])
  })

  it("treats an empty WebUI client id as not set", () => {
    const parsed = IdentityProviderInput.safeParse({ ...ENTRA, webuiClientId: "  " })
    expect(parsed.success && parsed.data.webuiClientId).toBeUndefined()
  })

  it("refuses a WebUI client id shared with the console, an agent or a native client, even while SSO is off", () => {
    for (const webuiClientId of [
      "admin-client",
      "agent-client",
      " agent-client ",
      "ellmgate-tui",
      "ellmgate-desktop",
      "ellmgate-vscode",
    ]) {
      expect(issues({ ...ENTRA, webuiClientId })).toEqual(["webuiClientId"])
      expect(issues({ ...ENTRA, enabled: false, webuiClientId })).toEqual(["webuiClientId"])
    }
  })

  it("refuses a WebUI client id that is also a gateway audience or differs only in letter case", () => {
    expect(issues({ ...ENTRA, webuiClientId: "webui-spa", additionalAudiences: ["webui-spa"] })).toEqual([
      "webuiClientId",
    ])
    expect(issues({ ...ENTRA, webuiClientId: "AGENT-CLIENT" })).toEqual(["webuiClientId"])
    expect(issues({ ...ENTRA, webuiClientId: "Ellmgate-WebUI" })).toEqual(["webuiClientId"])
  })

  it("refuses agent client ids and audiences that collide with Ellmgate's own client ids", () => {
    for (const reserved of ["ellmgate-webui", "ELLMGATE-TUI", "ellmgate-console", "ellmgate-console-chat"]) {
      expect(issues({ ...ENTRA, agentClientIds: [reserved] })).toContain("agentClientIds")
      expect(issues({ ...ENTRA, enabled: false, additionalAudiences: [reserved] })).toEqual(["additionalAudiences"])
    }
  })

  it("refuses a WebUI client id that is not a printable token", () => {
    expect(issues({ ...ENTRA, webuiClientId: "web ui" })).toEqual(["webuiClientId"])
    expect(issues({ ...ENTRA, webuiClientId: "x".repeat(257) })).toEqual(["webuiClientId"])
  })
})
