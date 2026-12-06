import { describe, expect, it } from "bun:test"
import { consolePageAllowed } from "./console-page-access"
import { SystemDiagnosticsView } from "./system-diagnostics-view"

describe("SystemDiagnosticsView", () => {
  it("shows the diagnostics on the settings page to manage_platform or view_configuration only", () => {
    expect(consolePageAllowed("/settings", { manage_platform: true })).toBe(true)
    expect(consolePageAllowed("/settings", { view_configuration: true })).toBe(true)
    expect(consolePageAllowed("/settings", { manage_devices: true, manage_security: true })).toBe(false)
    expect(consolePageAllowed("/settings", {})).toBe(false)
  })

  it("renders the database, Redis and single sign-on state from GET /api/v1/system/diagnostics", () => {
    expect(SystemDiagnosticsView.PATH).toBe("/api/v1/system/diagnostics")
    expect(
      SystemDiagnosticsView.fromResponse({
        data: {
          database: { state: "connected", latencyMs: 4 },
          redis: { state: "disconnected", latencyMs: null },
          ssoConfigured: true,
        },
      }),
    ).toEqual({
      ssoConfigured: true,
      db: { connected: true, latencyMs: 4 },
      redis: { connected: false, latencyMs: 0 },
    })
  })

  it("shows nothing for a diagnostics reply outside the contract", () => {
    expect(SystemDiagnosticsView.fromResponse({ data: { database: { state: "connected" } } })).toBeNull()
    expect(SystemDiagnosticsView.fromResponse({ error: { message: "Forbidden" } })).toBeNull()
    expect(SystemDiagnosticsView.fromResponse(null)).toBeNull()
  })
})
