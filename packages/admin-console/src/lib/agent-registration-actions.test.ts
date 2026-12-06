import { describe, expect, it } from "bun:test"
import { agentRegistrationActions, canCleanUpOfflineRegistrations } from "./agent-registration-actions"

const manager = { manage_devices: true }
const viewers = [{ view_fleet: true }, { view_all_usage: true }, { view_configuration: true }, {}]

const device = { agentType: "tui", revokedAt: null }
const revoked = { agentType: "tui", revokedAt: "2026-11-28T00:00:00.000Z" }
const integration = { agentType: "integration", revokedAt: null }

describe("agent registration actions", () => {
  it("offers Revoke and Restore to manage_devices only", () => {
    expect(agentRegistrationActions(device, "online", manager)).toEqual(["revoke"])
    expect(agentRegistrationActions(revoked, "offline", manager)).toEqual(["restore"])
    for (const flags of viewers) {
      expect(agentRegistrationActions(device, "online", flags)).toEqual([])
      expect(agentRegistrationActions(device, "offline", flags)).toEqual([])
      expect(agentRegistrationActions(revoked, "offline", flags)).toEqual([])
    }
  })

  it("offers Clean up only for a registration that is not revoked and not online", () => {
    expect(agentRegistrationActions(device, "stale", manager)).toEqual(["revoke", "clean_up"])
    expect(agentRegistrationActions(device, "offline", manager)).toEqual(["revoke", "clean_up"])
    expect(agentRegistrationActions(device, "online", manager)).not.toContain("clean_up")
    expect(agentRegistrationActions(revoked, "offline", manager)).not.toContain("clean_up")
  })

  it("offers no device actions for an integration registration", () => {
    expect(agentRegistrationActions(integration, "offline", manager)).toEqual([])
  })

  it("offers the bulk offline clean-up to manage_devices only", () => {
    expect(canCleanUpOfflineRegistrations(manager)).toBe(true)
    for (const flags of viewers) expect(canCleanUpOfflineRegistrations(flags)).toBe(false)
    expect(canCleanUpOfflineRegistrations(undefined)).toBe(false)
  })
})
