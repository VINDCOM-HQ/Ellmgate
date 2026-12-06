import { describe, expect, it } from "bun:test"
import { Tenant } from "@vindcom/platform-core/schemas/tenant"
import { TenantSettings } from "./tenant-settings"

const loaded = {
  name: "Home",
  slug: "home",
  enabled: true,
  consoleIdleTimeoutMinutes: 30,
  consoleAbsoluteTimeoutHours: 8,
  agentIdleTimeoutMinutes: 60,
  agentAbsoluteTimeoutHours: 24,
  pciMode: false,
}

describe("TenantSettings", () => {
  it("asks for confirmation only when a save would disable an enabled tenant", () => {
    expect(TenantSettings.needsDisableConfirmation(true, false)).toBe(true)
    expect(TenantSettings.needsDisableConfirmation(true, true)).toBe(false)
    expect(TenantSettings.needsDisableConfirmation(false, false)).toBe(false)
    expect(TenantSettings.needsDisableConfirmation(false, true)).toBe(false)
  })

  it("warns that disabling the tenant stops all AI traffic", () => {
    expect(TenantSettings.DISABLE_CONFIRMATION.message).toContain("stops all AI traffic")
    expect(TenantSettings.DISABLE_CONFIRMATION.confirmLabel).toBe("Disable tenant")
  })

  it("saves the enabled state and never sends the slug", () => {
    const body = TenantSettings.payload({ ...loaded, enabled: false })
    expect(body).toEqual({
      name: "Home",
      enabled: false,
      consoleIdleTimeoutMinutes: 30,
      consoleAbsoluteTimeoutHours: 8,
      agentIdleTimeoutMinutes: 60,
      agentAbsoluteTimeoutHours: 24,
      pciMode: false,
    })
    expect("slug" in body).toBe(false)
  })

  it("loads a stored session duration of 0 as the duration that is enforced", () => {
    const settings = TenantSettings.fromApi({ ...loaded, consoleAbsoluteTimeoutHours: 0, agentAbsoluteTimeoutHours: 0 })
    expect(settings.consoleAbsoluteTimeoutHours).toBe(8)
    expect(settings.agentAbsoluteTimeoutHours).toBe(24)
  })

  it("loads defaults for missing values and keeps a disabled tenant disabled", () => {
    expect(TenantSettings.fromApi({ name: "Home", slug: "home", enabled: false })).toEqual({
      name: "Home",
      slug: "home",
      enabled: false,
      consoleIdleTimeoutMinutes: 30,
      consoleAbsoluteTimeoutHours: 8,
      agentIdleTimeoutMinutes: 60,
      agentAbsoluteTimeoutHours: 24,
      pciMode: false,
    })
  })

  it("loads the console idle timeout and saves it with PATCH /api/v1/tenant", () => {
    const settings = TenantSettings.fromApi({ ...loaded, consoleIdleTimeoutMinutes: 45 })
    expect(settings.consoleIdleTimeoutMinutes).toBe(45)
    const request = TenantSettings.saveRequest({ ...settings, consoleIdleTimeoutMinutes: 90 })
    expect(TenantSettings.PATH).toBe("/api/v1/tenant")
    expect(request.method).toBe("PATCH")
    expect(new Headers(request.headers).get("content-type")).toBe("application/json")
    expect(JSON.parse(String(request.body)).consoleIdleTimeoutMinutes).toBe(90)
  })

  it("offers a console idle timeout from 1 to 120 minutes, inside the 1 to 480 the API accepts", () => {
    expect(TenantSettings.CONSOLE_IDLE_MIN_MINUTES).toBe(1)
    expect(TenantSettings.consoleIdleMaxMinutes(false)).toBe(120)
    for (const minutes of [TenantSettings.CONSOLE_IDLE_MIN_MINUTES, TenantSettings.consoleIdleMaxMinutes(false)]) {
      expect(Tenant.IdleTimeoutMinutes.safeParse(minutes).success).toBe(true)
    }
    expect(Tenant.IdleTimeoutMinutes.safeParse(0).success).toBe(false)
    expect(Tenant.IdleTimeoutMinutes.safeParse(481).success).toBe(false)
  })

  it("caps the console idle timeout at 15 minutes once PCI mode is turned on", () => {
    expect(TenantSettings.consoleIdleMaxMinutes(true)).toBe(15)
    const capped = TenantSettings.withPciMode({ ...loaded, consoleIdleTimeoutMinutes: 60 }, true)
    expect(capped.pciMode).toBe(true)
    expect(capped.consoleIdleTimeoutMinutes).toBe(15)
    expect(JSON.parse(String(TenantSettings.saveRequest(capped).body)).consoleIdleTimeoutMinutes).toBe(15)
    expect(
      TenantSettings.withPciMode({ ...loaded, consoleIdleTimeoutMinutes: 10 }, true).consoleIdleTimeoutMinutes,
    ).toBe(10)
    const released = TenantSettings.withPciMode(capped, false)
    expect(released.pciMode).toBe(false)
    expect(released.consoleIdleTimeoutMinutes).toBe(15)
  })

  it("offers Save Settings only to manage_platform, not to a configuration viewer", () => {
    expect(TenantSettings.canSave({ manage_platform: true })).toBe(true)
    expect(TenantSettings.canSave({ view_configuration: true })).toBe(false)
    expect(TenantSettings.canSave({ manage_devices: true, manage_security: true })).toBe(false)
    expect(TenantSettings.canSave(undefined)).toBe(false)
  })
})
