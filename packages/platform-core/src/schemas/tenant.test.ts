import { describe, expect, it } from "bun:test"
import { Tenant } from "./tenant"

const BASE = {
  id: "a0000000-0000-4000-8000-000000000001",
  name: "Example",
  slug: "example",
  entraDirectoryId: "b0000000-0000-4000-8000-000000000002",
  idpDirectoryId: "local",
  createdAt: "2026-11-13T00:00:00.000Z",
  updatedAt: "2026-11-13T00:00:00.000Z",
}

describe("Tenant idle timeouts", () => {
  it("rejects an idle timeout of 0, which would refuse every session", () => {
    expect(Tenant.Info.safeParse({ ...BASE, consoleIdleTimeoutMinutes: 0 }).success).toBe(false)
    expect(Tenant.Info.safeParse({ ...BASE, agentIdleTimeoutMinutes: 0 }).success).toBe(false)
    expect(Tenant.Update.safeParse({ consoleIdleTimeoutMinutes: 0 }).success).toBe(false)
    expect(Tenant.Update.safeParse({ agentIdleTimeoutMinutes: 0 }).success).toBe(false)
  })

  it("accepts 1 to 480 minutes", () => {
    expect(Tenant.Update.safeParse({ consoleIdleTimeoutMinutes: 1, agentIdleTimeoutMinutes: 480 }).success).toBe(true)
    expect(Tenant.Update.safeParse({ consoleIdleTimeoutMinutes: 481 }).success).toBe(false)
  })

  it("defaults PCI mode to off", () => {
    expect(Tenant.Info.parse(BASE).pciMode).toBe(false)
    expect(Tenant.Update.safeParse({ pciMode: true }).success).toBe(true)
  })
})

describe("Tenant.effectiveConsoleIdleTimeoutMinutes", () => {
  it("caps the console idle timeout at 15 minutes in PCI mode", () => {
    expect(Tenant.effectiveConsoleIdleTimeoutMinutes({ consoleIdleTimeoutMinutes: 30, pciMode: true })).toBe(15)
    expect(Tenant.effectiveConsoleIdleTimeoutMinutes({ consoleIdleTimeoutMinutes: 10, pciMode: true })).toBe(10)
  })

  it("keeps the configured value outside PCI mode and never returns 0", () => {
    expect(Tenant.effectiveConsoleIdleTimeoutMinutes({ consoleIdleTimeoutMinutes: 120, pciMode: false })).toBe(120)
    expect(Tenant.effectiveConsoleIdleTimeoutMinutes({ consoleIdleTimeoutMinutes: 0, pciMode: false })).toBe(1)
    expect(Tenant.effectiveConsoleIdleTimeoutMinutes({ consoleIdleTimeoutMinutes: null, pciMode: null })).toBe(30)
  })
})

describe("Tenant.pciPasswordCompositionError", () => {
  it("requires at least one letter and one digit", () => {
    expect(Tenant.pciPasswordCompositionError("abcdefghijkl")).not.toBeNull()
    expect(Tenant.pciPasswordCompositionError("123456789012")).not.toBeNull()
    expect(Tenant.pciPasswordCompositionError("abcdefghijk1")).toBeNull()
  })
})
