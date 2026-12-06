import { describe, expect, it } from "bun:test"
import {
  PRIVILEGED_ROLE_PERMISSIONS,
  REVIEWED_ACCESS_ROLE_PERMISSIONS,
} from "@vindcom/platform-core/security/role-matching"
import {
  CONSOLE_PERMISSION_KEYS,
  PERMISSION_FLAGS,
  TENANT_DEFAULT_CONSOLE_PERMISSIONS,
  effectiveConsoleFlags,
  requiresConsoleAccess,
} from "./role-permission-catalogue"

describe("effectiveConsoleFlags", () => {
  it("keeps every flag for someone who may sign in to the console", () => {
    const flags = { console_access: true, manage_ai: true, use_agent: true }
    expect(effectiveConsoleFlags(flags)).toEqual(flags)
  })

  it("drops every console permission when console_access is missing, keeping app flags", () => {
    expect(
      effectiveConsoleFlags({
        manage_admin_roles: true,
        view_fleet: true,
        view_observability_content: true,
        use_tools: true,
      }),
    ).toEqual({ use_tools: true })
  })

  it("does not change its input", () => {
    const flags = Object.freeze({ manage_ai: true, use_agent: true })
    effectiveConsoleFlags(flags)
    expect(flags).toEqual({ manage_ai: true, use_agent: true })
  })
})

describe("requiresConsoleAccess", () => {
  it("is true for every catalogued console permission", () => {
    expect(CONSOLE_PERMISSION_KEYS.every((key) => requiresConsoleAccess(key))).toBe(true)
  })

  it("is false for app permissions", () => {
    expect(requiresConsoleAccess("use_agent")).toBe(false)
    expect(requiresConsoleAccess("use_tools")).toBe(false)
  })
})

describe("tenant-wide roles", () => {
  it("cannot carry any console permission except the explicitly allowed ones", () => {
    const guarded = new Set<string>([...PRIVILEGED_ROLE_PERMISSIONS, ...REVIEWED_ACCESS_ROLE_PERMISSIONS])
    const open = CONSOLE_PERMISSION_KEYS.filter((key) => !guarded.has(key))
    expect(open).toEqual([...TENANT_DEFAULT_CONSOLE_PERMISSIONS])
  })

  it("never lets conversation content be given to everyone", () => {
    expect(REVIEWED_ACCESS_ROLE_PERMISSIONS).toContain("view_observability_content")
    expect(TENANT_DEFAULT_CONSOLE_PERMISSIONS).not.toContain("view_observability_content")
  })
})

describe("manage_platform description", () => {
  it("does not promise branding, because the console name, logos and theme are fixed", () => {
    const definition = PERMISSION_FLAGS.find((flag) => flag.key === "manage_platform")
    expect(definition?.description.toLowerCase()).not.toContain("branding")
  })
})
