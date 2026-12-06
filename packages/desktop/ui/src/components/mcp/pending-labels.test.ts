import { describe, expect, test } from "bun:test"
import { dict as en } from "@/i18n/en"
import {
  MCP_CREDENTIAL_MODES,
  MCP_PENDING_REASONS,
  mcpCredentialModeLabel,
  mcpPendingLabels,
  mcpPendingReasonLabel,
} from "./pending-labels"

const english: Readonly<Record<string, string>> = en

describe("MCP credential mode labels", () => {
  test("every credential mode the engine reports has its own human label", () => {
    const keys = MCP_CREDENTIAL_MODES.map((mode) => mcpCredentialModeLabel(mode).key)
    expect(new Set(keys).size).toBe(MCP_CREDENTIAL_MODES.length)
    MCP_CREDENTIAL_MODES.forEach((mode) => {
      const label = mcpCredentialModeLabel(mode)
      expect(label.params).toBeUndefined()
      expect(english[label.key]).toBeDefined()
      expect(english[label.key]).not.toContain(mode)
    })
  })

  test("per-user OAuth reads as a phrase, not the wire code", () => {
    expect(english[mcpCredentialModeLabel("per_user_oauth").key]).toBe("Per-user OAuth")
  })

  test("an unknown mode falls back to a generic label that names the code", () => {
    expect(mcpCredentialModeLabel("quantum_key")).toEqual({
      key: "mcpPanel.credential.other",
      params: { code: "quantum_key" },
    })
  })
})

describe("MCP pending reason labels", () => {
  test("every reason the engine reports has its own human label", () => {
    const keys = MCP_PENDING_REASONS.map((reason) => mcpPendingReasonLabel(reason).key)
    expect(new Set(keys).size).toBe(MCP_PENDING_REASONS.length)
    MCP_PENDING_REASONS.forEach((reason) => {
      const label = mcpPendingReasonLabel(reason)
      expect(label.params).toBeUndefined()
      expect(english[label.key]).toBeDefined()
      expect(english[label.key]).not.toContain(reason)
    })
  })

  test("an unknown reason falls back to a generic label that names the code", () => {
    expect(mcpPendingReasonLabel("cosmic_rays")).toEqual({
      key: "mcpPanel.reason.other",
      params: { code: "cosmic_rays" },
    })
  })
})

describe("mcpPendingLabels", () => {
  test("labels the credential mode, then the reason", () => {
    expect(mcpPendingLabels({ credentialMode: "per_user_oauth", reason: "user_authorization_required" })).toEqual([
      { key: "mcpPanel.credential.per_user_oauth" },
      { key: "mcpPanel.reason.user_authorization_required" },
    ])
  })

  test("skips what the engine did not report", () => {
    expect(mcpPendingLabels({ reason: " server_unreachable " })).toEqual([
      { key: "mcpPanel.reason.server_unreachable" },
    ])
    expect(mcpPendingLabels({ credentialMode: "  " })).toEqual([])
    expect(mcpPendingLabels(undefined)).toEqual([])
  })
})
