import { describe, expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import {
  BUILT_IN_ROLES,
  GLOBAL_ADMINISTRATOR_PERMISSIONS,
  builtInRole,
  builtInRoleDescription,
  isAdministrativeRole,
  isGlobalAdministratorRole,
} from "./built-in-roles"
import { CONSOLE_PERMISSION_KEYS } from "./role-permission-catalogue"
import { PRIVILEGED_ROLE_PERMISSIONS, resolveRoleApplicability } from "@vindcom/platform-core/security/role-matching"

const MIGRATION = join(import.meta.dir, "..", "..", "migrations", "0276_built_in_admin_roles.sql")

const keysOf = (name: string): string[] => Object.keys(builtInRole(name)?.permissions ?? {}).sort()

describe("built-in roles", () => {
  it("has exactly the owner-approved names", () => {
    expect(BUILT_IN_ROLES.map((role) => role.name)).toEqual([
      "Global Administrator",
      "Security Administrator",
      "User Administrator",
      "Device Administrator",
      "AI Administrator",
      "Usage & Billing Administrator",
      "Knowledge Administrator",
      "Global Reader",
      "Audit Reader",
      "User",
      "Developer",
    ])
  })

  it("gives the Global Administrator every console permission except conversation content", () => {
    expect(keysOf("Global Administrator")).toEqual(
      CONSOLE_PERMISSION_KEYS.filter((key) => key !== "view_observability_content").sort(),
    )
    expect(GLOBAL_ADMINISTRATOR_PERMISSIONS.manage_admin_roles).toBe(true)
  })

  it("gives no built-in role conversation content", () => {
    expect(BUILT_IN_ROLES.filter((role) => role.permissions.view_observability_content)).toEqual([])
  })

  it("gives every administrator role console access and no end-user role any console permission", () => {
    for (const role of BUILT_IN_ROLES) {
      if (role.kind === "administrator") expect(role.permissions.console_access).toBe(true)
      else expect(isAdministrativeRole(role.permissions)).toBe(false)
    }
  })

  it("keeps the Global Reader to view permissions plus console access", () => {
    expect(keysOf("Global Reader").filter((key) => !key.startsWith("view_") && key !== "console_access")).toEqual([])
    expect(keysOf("Global Reader")).toContain("view_configuration")
  })

  it("keeps the Audit Reader to the audit trail and operational logs", () => {
    expect(keysOf("Audit Reader")).toEqual(["console_access", "view_audit_trail", "view_operational_logs"])
  })

  it("makes every administrator role privileged so it can never apply to everyone", () => {
    for (const role of BUILT_IN_ROLES.filter((candidate) => candidate.kind === "administrator")) {
      expect(PRIVILEGED_ROLE_PERMISSIONS.some((key) => role.permissions[key] === true)).toBe(true)
      expect(resolveRoleApplicability({ ...role, applicability: "tenant_default" })).toBe("invalid")
    }
  })

  it("lets User and Developer apply to everyone", () => {
    for (const name of ["User", "Developer"]) {
      const role = builtInRole(name)!
      expect(resolveRoleApplicability({ ...role, applicability: role.applicability })).toBe("tenant_default")
    }
  })

  it("describes built-in roles only when they are system roles", () => {
    expect(builtInRoleDescription({ isSystem: true, name: "Audit Reader" })).toContain("audit trail")
    expect(builtInRoleDescription({ isSystem: false, name: "Audit Reader" })).toBeNull()
    expect(isGlobalAdministratorRole({ isSystem: true, name: "Global Administrator" })).toBe(true)
    expect(isGlobalAdministratorRole({ isSystem: false, name: "Global Administrator" })).toBe(false)
  })

  it("seeds existing deployments with exactly these definitions in migration 0276", () => {
    const sql = readFileSync(MIGRATION, "utf8")
    for (const role of BUILT_IN_ROLES) {
      const row = `('${role.name}', '${JSON.stringify(role.permissions)}'::jsonb, '${role.applicability}')`
      expect(sql).toContain(row)
    }
  })
})
