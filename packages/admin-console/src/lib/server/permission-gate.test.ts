import { describe, expect, it } from "bun:test"
import { CONSOLE_PERMISSION_KEYS } from "#lib/role-permission-catalogue.ts"
import { PermissionGate } from "./permission-gate"

describe("PermissionGate.mergedFlags", () => {
  it("merges true flags across every matched role and ignores non-boolean values", () => {
    expect(
      PermissionGate.mergedFlags([
        { permissions: { manage_ai: true, view_fleet: false } },
        { permissions: { console_access: true, effortPolicy: { maxEffort: "high" } } },
        { permissions: null },
      ]),
    ).toEqual({ manage_ai: true, console_access: true })
  })
})

describe("PermissionGate.verdict", () => {
  it("allows a console user holding one of the listed permissions", () => {
    expect(
      PermissionGate.verdict({ console_access: true, view_configuration: true }, ["manage_ai", "view_configuration"]),
    ).toBe("allowed")
  })

  it.each(CONSOLE_PERMISSION_KEYS.filter((key) => key !== "console_access"))(
    "refuses %s without console_access even when a role carries it",
    (permission) => {
      expect(PermissionGate.verdict({ [permission]: true }, [permission])).toBe("console_access_required")
    },
  )

  it("reports a missing permission when nothing listed is held", () => {
    expect(PermissionGate.verdict({ console_access: true }, ["manage_ai"])).toBe("missing_permission")
  })

  it("lets app permissions through without console_access", () => {
    expect(PermissionGate.verdict({ use_agent: true }, ["use_agent"])).toBe("allowed")
  })
})

describe("PermissionGate.refusal", () => {
  it("names the console access requirement with a closed code", () => {
    const error = PermissionGate.refusal("console_access_required", ["manage_ai"])
    expect(error.status).toBe(403)
    expect(error.code).toBe(PermissionGate.CONSOLE_ACCESS_REQUIRED_CODE)
    expect(error.details).toEqual({ permission: "manage_ai" })
  })

  it("keeps the generic insufficient permissions refusal otherwise", () => {
    const error = PermissionGate.refusal("missing_permission", ["manage_ai", "view_configuration"])
    expect(error.status).toBe(403)
    expect(error.code).toBe("forbidden")
    expect(error.message).toBe("Insufficient permissions")
    expect(error.details).toEqual({ permission: "manage_ai | view_configuration" })
  })
})
