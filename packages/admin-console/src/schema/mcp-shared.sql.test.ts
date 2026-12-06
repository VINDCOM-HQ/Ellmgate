import { describe, expect, it } from "bun:test"
import * as mcpShared from "./mcp-shared.sql"

describe("mcp shared vocabularies", () => {
  it("ships exactly the five settled credential modes", () => {
    expect(mcpShared.mcpCredentialModes).toEqual(["none", "tenant_shared", "per_user_oauth", "ema", "identity_forward"])
  })

  it("has no client_credentials, per_user_header or token_exchange mode", () => {
    const modes = mcpShared.mcpCredentialModes as readonly string[]
    expect(modes).not.toContain("client_credentials")
    expect(modes).not.toContain("per_user_header")
    expect(modes).not.toContain("token_exchange")
  })

  it("exports no transport vocabulary, because stdio is decommissioned and remote is the only transport", () => {
    const exported = Object.keys(mcpShared)
    expect(exported).not.toContain("mcpTransports")
    expect(exported.filter((name) => /transport/i.test(name))).toEqual([])
    expect(exported.filter((name) => /stdio/i.test(name))).toEqual([])
  })

  it("exports no per-user credential vocabulary, because the token vault lives in the gateway", () => {
    const exported = Object.keys(mcpShared)
    expect(exported).not.toContain("mcpUserCredentialStatuses")
    expect(exported).not.toContain("mcpCredentialPurposes")
  })

  it("exports no principal precedence ladder, because the policy model is a flat union", () => {
    const exported = Object.keys(mcpShared)
    expect(exported).not.toContain("MCP_PRINCIPAL_PRECEDENCE")
    expect(exported.filter((name) => /precedence/i.test(name))).toEqual([])
  })

  it("offers exactly two grant effects, so absence is never representable as a third state", () => {
    expect(mcpShared.mcpGrantEffects).toEqual(["allow", "deny"])
  })

  it("carries the principal types the grant tables model", () => {
    expect(mcpShared.mcpPrincipalTypes).toEqual([
      "tenant_default",
      "role",
      "department",
      "agent_persona",
      "integration_access_key",
      "user",
    ])
  })

  it("carries the server approval lifecycle including the archived terminal state", () => {
    expect(mcpShared.mcpApprovalStates).toEqual(["draft", "approved", "suspended", "archived"])
  })

  it("carries no pending_approval state, because nothing writes one and nothing could clear it", () => {
    expect(mcpShared.mcpApprovalStates).not.toContain("pending_approval")
  })

  it("carries a health vocabulary that is a superset of every client's, so no client has to invent one", () => {
    expect(mcpShared.mcpHealthStatuses).toEqual([
      "unknown",
      "connecting",
      "connected",
      "disabled",
      "needs_auth",
      "needs_client_registration",
      "credential_error",
      "failed",
    ])
  })

  it("models all three OAuth client registration modes, with the pasted path first", () => {
    expect(mcpShared.mcpClientRegistrationModes).toEqual(["pre_registered", "cimd", "dcr"])
    expect(mcpShared.mcpClientRegistrationModes[0]).toBe("pre_registered")
  })

  it("carries the tool approval and drift vocabulary", () => {
    expect(mcpShared.mcpToolApprovalStates).toEqual([
      "pending",
      "approved",
      "blocked",
      "drifted",
      "pending_description_review",
      "withdrawn",
    ])
  })

  it("carries the discovery status vocabulary", () => {
    expect(mcpShared.mcpDiscoveryStatuses).toEqual(["pending", "synced", "error", "awaiting_credential"])
  })

  it("carries the capability type vocabulary with tool first", () => {
    expect(mcpShared.mcpCapabilityTypes).toEqual(["tool", "prompt", "resource", "resource_template"])
  })

  it("carries the tool severity vocabulary", () => {
    expect(mcpShared.mcpToolSeverities).toEqual(["read", "unknown", "destructive", "forced"])
  })

  it("pins the grant policy version and the MCP protocol version", () => {
    expect(mcpShared.MCP_GRANT_POLICY_VERSION).toBe("mcp-grant-v1")
    expect(mcpShared.MCP_PROTOCOL_VERSION).toBe("2025-11-25")
    expect(mcpShared.MCP_PROTOCOL_VERSION_MODERN).toBe("2026-07-28")
    expect(mcpShared.SUPPORTED_MCP_PROTOCOL_VERSIONS).toEqual(["2026-07-28", "2025-11-25"])
  })

  it("builds an injective wire name whose server half can never contain an underscore", () => {
    expect(mcpShared.buildMcpWireName("github", "create_issue")).toBe("github__create_issue")
    expect(mcpShared.buildMcpWireName("a-b", "c")).toBe("a-b__c")
    expect(mcpShared.buildMcpWireName("a", "b_c")).toBe("a__b_c")
    expect(mcpShared.buildMcpWireName("a-b", "c")).not.toBe(mcpShared.buildMcpWireName("a", "b_c"))
  })

  it("recovers the server slug from a wire name by splitting on the first double underscore", () => {
    expect(mcpShared.splitMcpWireName("github__create_issue")).toEqual({
      slug: "github",
      toolName: "create_issue",
    })
    expect(mcpShared.splitMcpWireName("a__b_c")).toEqual({ slug: "a", toolName: "b_c" })
    expect(mcpShared.splitMcpWireName("a__b__c")).toEqual({ slug: "a", toolName: "b__c" })
    expect(mcpShared.splitMcpWireName("nodelimiter")).toBeUndefined()
  })

  it("rejects a slug containing an underscore, which is what makes the wire name injective", () => {
    expect(mcpShared.isValidMcpServerSlug("github")).toBe(true)
    expect(mcpShared.isValidMcpServerSlug("git-hub-2")).toBe(true)
    expect(mcpShared.isValidMcpServerSlug("git_hub")).toBe(false)
    expect(mcpShared.isValidMcpServerSlug("-leading")).toBe(false)
    expect(mcpShared.isValidMcpServerSlug("UPPER")).toBe(false)
    expect(mcpShared.isValidMcpServerSlug("")).toBe(false)
    expect(mcpShared.isValidMcpServerSlug("a".repeat(65))).toBe(false)
  })

  it("rejects non-ASCII tool names outright rather than sanitising them into a collision", () => {
    expect(mcpShared.isValidMcpToolName("create_issue")).toBe(true)
    expect(mcpShared.isValidMcpToolName("list.repos")).toBe(true)
    expect(mcpShared.isValidMcpToolName("githüb")).toBe(false)
    expect(mcpShared.isValidMcpToolName("tool name")).toBe(false)
    expect(mcpShared.isValidMcpToolName("")).toBe(false)
  })

  it("derives destructive and idempotent hints fail-closed when the server sent no hint", () => {
    expect(mcpShared.resolveDestructiveHint(null)).toBe(true)
    expect(mcpShared.resolveDestructiveHint(undefined)).toBe(true)
    expect(mcpShared.resolveDestructiveHint(false)).toBe(false)
    expect(mcpShared.resolveIdempotentHint(null)).toBe(false)
    expect(mcpShared.resolveIdempotentHint(true)).toBe(true)
  })
})
