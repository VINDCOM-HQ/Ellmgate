import { describe, expect, it } from "bun:test"
import {
  MCP_IMPLEMENTED_CREDENTIAL_MODES,
  isImplementedMcpCredentialMode,
  mcpCredentialModeIsHeadlessCapable,
  unimplementedMcpCredentialModes,
} from "@vindcom/platform-core/schemas/mcp-server"
import {
  MCP_CREDENTIAL_MODE_OPTIONS,
  MCP_SELECTABLE_CREDENTIAL_MODES,
  isSelectableMcpCredentialMode,
  toSelectableMcpCredentialMode,
} from "./mcp-credential-modes"

describe("mcp credential mode vocabulary offered by the console", () => {
  it("offers exactly the modes the runtime implements", () => {
    expect([...MCP_SELECTABLE_CREDENTIAL_MODES]).toEqual([...MCP_IMPLEMENTED_CREDENTIAL_MODES])
  })

  it("offers no mode the runtime cannot honour", () => {
    for (const mode of unimplementedMcpCredentialModes()) {
      expect(isSelectableMcpCredentialMode(mode)).toBe(false)
      expect(MCP_CREDENTIAL_MODE_OPTIONS.some((option) => String(option.value) === mode)).toBe(false)
    }
  })

  it("names ema and identity_forward as the modes it withholds", () => {
    expect([...unimplementedMcpCredentialModes()]).toEqual(["ema", "identity_forward"])
  })

  it("gives every selectable mode exactly one option with a label and a description", () => {
    expect(MCP_CREDENTIAL_MODE_OPTIONS.map((option) => option.value)).toEqual([...MCP_SELECTABLE_CREDENTIAL_MODES])
    for (const option of MCP_CREDENTIAL_MODE_OPTIONS) {
      expect(isImplementedMcpCredentialMode(option.value)).toBe(true)
      expect(option.label.length).toBeGreaterThan(0)
      expect(option.description.length).toBeGreaterThan(0)
    }
  })

  it("falls back to none for a stored mode the form cannot render", () => {
    expect(toSelectableMcpCredentialMode("ema")).toBe("none")
    expect(toSelectableMcpCredentialMode(null)).toBe("none")
    expect(toSelectableMcpCredentialMode(undefined)).toBe("none")
    expect(toSelectableMcpCredentialMode("per_user_oauth")).toBe("per_user_oauth")
  })
})

describe("headless activation", () => {
  it("allows modes a machine client can satisfy on its own", () => {
    expect(mcpCredentialModeIsHeadlessCapable("none")).toBe(true)
    expect(mcpCredentialModeIsHeadlessCapable("tenant_shared")).toBe(true)
  })

  it("refuses modes that need a person at a browser", () => {
    expect(mcpCredentialModeIsHeadlessCapable("per_user_oauth")).toBe(false)
  })

  it("refuses an unrecognised mode rather than assuming it is safe", () => {
    expect(mcpCredentialModeIsHeadlessCapable("ema")).toBe(false)
    expect(mcpCredentialModeIsHeadlessCapable("identity_forward")).toBe(false)
    expect(mcpCredentialModeIsHeadlessCapable("")).toBe(false)
  })
})
