import { describe, expect, it } from "bun:test"
import {
  MCP_CALL_SETTINGS_HELP,
  defaultMcpCallSettingsForm,
  mcpCallSettingsFields,
  mcpCallSettingsFormOf,
} from "./mcp-call-settings-form"

describe("MCP call settings form", () => {
  it("starts new servers on the stored defaults: 30 second timeouts, untrusted annotations, no capture", () => {
    expect(defaultMcpCallSettingsForm()).toEqual({
      connectTimeoutSeconds: "30",
      toolCallTimeoutSeconds: "30",
      annotationTrust: "untrusted",
      capturePayloads: false,
    })
  })

  it("shows a stored server's settings in whole seconds", () => {
    expect(
      mcpCallSettingsFormOf({
        connectTimeoutMs: 45_000,
        toolCallTimeoutMs: 120_000,
        annotationTrust: "trusted",
        capturePayloads: true,
      }),
    ).toEqual({ connectTimeoutSeconds: "45", toolCallTimeoutSeconds: "120", annotationTrust: "trusted", capturePayloads: true })
  })

  it("falls back to the defaults for a server that predates the settings or holds an unknown trust level", () => {
    expect(mcpCallSettingsFormOf({ annotationTrust: "sometimes" })).toEqual(defaultMcpCallSettingsForm())
  })

  it("sends the settings in milliseconds, as the API takes them", () => {
    expect(
      mcpCallSettingsFields({
        connectTimeoutSeconds: " 45 ",
        toolCallTimeoutSeconds: "300",
        annotationTrust: "trusted",
        capturePayloads: true,
      }),
    ).toEqual({
      ok: true,
      fields: { connectTimeoutMs: 45_000, toolCallTimeoutMs: 300_000, annotationTrust: "trusted", capturePayloads: true },
    })
  })

  it("refuses a timeout that is not a whole number of seconds from 1 to 300", () => {
    for (const value of ["0", "301", "1.5", "", "ten", "-3"]) {
      const result = mcpCallSettingsFields({ ...defaultMcpCallSettingsForm(), toolCallTimeoutSeconds: value })
      expect(result.ok).toBe(false)
      if (!result.ok) expect(result.message).toBe("Timeouts must be whole seconds from 1 to 300.")
    }
  })

  it("explains that untrusted annotations never lower a tool's risk", () => {
    expect(MCP_CALL_SETTINGS_HELP.annotationTrust).toContain("Untrusted")
    expect(MCP_CALL_SETTINGS_HELP.annotationTrust).toContain("never lower")
    expect(MCP_CALL_SETTINGS_HELP.connectTimeout).toContain("1 to 300")
    expect(MCP_CALL_SETTINGS_HELP.toolCallTimeout).toContain("1 to 300")
    expect(MCP_CALL_SETTINGS_HELP.capturePayloads.length).toBeGreaterThan(0)
  })

  it("uses no em or en dashes in its help text", () => {
    expect(Object.values(MCP_CALL_SETTINGS_HELP).join(" ")).not.toMatch(new RegExp(`[${String.fromCharCode(0x2013)}${String.fromCharCode(0x2014)}]`))
  })
})
