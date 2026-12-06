import { describe, expect, test } from "bun:test"
import { assertSafeRuntimeRole } from "./db-runtime-role"

describe("runtime database RLS enforcement", () => {
  test("allows the dedicated nonprivileged deployment role", () => {
    expect(() => assertSafeRuntimeRole({ superuser: false, bypassRls: false, rowSecurity: "on" })).not.toThrow()
  })
  test.each([
    { superuser: true, bypassRls: false, rowSecurity: "on" },
    { superuser: false, bypassRls: true, rowSecurity: "on" },
    { superuser: false, bypassRls: false, rowSecurity: "off" },
  ])("refuses unsafe runtime role %o", (role) => {
    expect(() => assertSafeRuntimeRole(role)).toThrow("runtime role")
  })
})
