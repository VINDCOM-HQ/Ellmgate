import { describe, expect, it } from "bun:test"
import { describeMcpServerAuthentication } from "#lib/components/mcp-servers/mcp-server-authentication.ts"
import type { McpServer } from "#lib/components/mcp-servers/mcp-server-types.ts"

function server(overrides: Partial<McpServer> = {}): McpServer {
  return {
    id: "11110000-0000-4000-8000-0000000000a1",
    name: "GitHub",
    description: null,
    type: "remote",
    command: [],
    args: [],
    env: {},
    secrets: {},
    headers: {},
    url: "https://api.githubcopilot.com/mcp/",
    enabled: true,
    approvalState: "approved",
    credentialMode: "none",
    oauthClientId: null,
    hasTenantCredential: false,
    tenantCredentialHeader: "Authorization",
    tenantCredentialScheme: "Bearer",
    tenantCredentialUpdatedAt: null,
    ...overrides,
  }
}

describe("what a server's authentication cell says it holds", () => {
  it("never reports a per-user OAuth server as holding nothing", () => {
    const view = describeMcpServerAuthentication(server({ credentialMode: "per_user_oauth" }))
    expect(view.label).toBe("Per-user OAuth")
    expect(view.detail).toBe("Held by each person")
    expect(view.detail).not.toBe("None")
    expect(view.needsAttention).toBe(false)
  })

  it("still lists the non-secret configuration a per-user OAuth server carries", () => {
    const view = describeMcpServerAuthentication(
      server({ credentialMode: "per_user_oauth", headers: { "X-Workspace-Id": "acme" } }),
    )
    expect(view.detail).toBe("Held by each person, 1 header")
  })

  it("says a shared key is stored when the deployment holds one", () => {
    const view = describeMcpServerAuthentication(server({ credentialMode: "tenant_shared", hasTenantCredential: true }))
    expect(view.label).toBe("Shared API key")
    expect(view.detail).toBe("Key stored")
    expect(view.needsAttention).toBe(false)
  })

  it("calls out a shared-key server that has no key yet, because it cannot connect", () => {
    const view = describeMcpServerAuthentication(
      server({ credentialMode: "tenant_shared", hasTenantCredential: false }),
    )
    expect(view.detail).toBe("No key stored yet")
    expect(view.needsAttention).toBe(true)
  })

  it("leaves the detail line empty when the badge alone is the whole truth", () => {
    expect(describeMcpServerAuthentication(server({ credentialMode: "none" })).detail).toBe("")
  })

  it("lists variables, secrets and headers a server carries beyond its credential", () => {
    const view = describeMcpServerAuthentication(
      server({
        credentialMode: "none",
        env: { REGION: "au", TIER: "gold" },
        secrets: { TOKEN: "set" },
        headers: { "X-Workspace-Id": "acme", "X-Api-Version": "2" },
      }),
    )
    expect(view.detail).toBe("2 variables, 1 secret, 2 headers")
  })

  it("counts one of anything in the singular", () => {
    const view = describeMcpServerAuthentication(
      server({ credentialMode: "none", env: { REGION: "au" }, secrets: { TOKEN: "set" }, headers: { A: "b" } }),
    )
    expect(view.detail).toBe("1 variable, 1 secret, 1 header")
  })

  it("treats a credential mode it does not recognise as no credential at all", () => {
    const view = describeMcpServerAuthentication(server({ credentialMode: "identity_forward" }))
    expect(view.label).toBe("None")
    expect(view.badgeClass).toBe("badge-gray")
  })

  it("gives every mode its own badge so the column reads pre-attentively", () => {
    expect(describeMcpServerAuthentication(server({ credentialMode: "per_user_oauth" })).badgeClass).toBe(
      "badge-purple",
    )
    expect(describeMcpServerAuthentication(server({ credentialMode: "tenant_shared" })).badgeClass).toBe("badge-amber")
    expect(describeMcpServerAuthentication(server({ credentialMode: "none" })).badgeClass).toBe("badge-gray")
  })

  it("explains each mode in the tooltip rather than in a column of its own", () => {
    expect(describeMcpServerAuthentication(server({ credentialMode: "per_user_oauth" })).title).toContain(
      "their own account",
    )
    expect(
      describeMcpServerAuthentication(server({ credentialMode: "tenant_shared", hasTenantCredential: true })).title,
    ).toContain("everyone")
    expect(
      describeMcpServerAuthentication(server({ credentialMode: "tenant_shared", hasTenantCredential: false })).title,
    ).toContain("no key has been stored")
    expect(describeMcpServerAuthentication(server({ credentialMode: "none" })).title).toContain("no credential")
  })
})
