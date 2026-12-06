import { describe, expect, it } from "bun:test"
import {
  GATEWAY_BUDGET_READ_PERMISSIONS,
  RESERVATION_HEALTH_PERMISSIONS,
  ROLE_DIRECTORY_PERMISSIONS,
  USER_DIRECTORY_PERMISSIONS,
  holdsAny,
} from "./access-permissions"

describe("ROLE_DIRECTORY_PERMISSIONS", () => {
  it("does not let a department usage viewer list every role in the organisation", () => {
    expect(ROLE_DIRECTORY_PERMISSIONS).not.toContain("view_department_usage")
  })

  it("still lets the role managers, view_configuration and the area managers that scope to roles read roles", () => {
    for (const permission of ["manage_admin_roles", "manage_role_assignments", "view_configuration", "manage_ai"]) {
      expect(ROLE_DIRECTORY_PERMISSIONS).toContain(permission)
    }
  })

  it("keeps the department-scoped user directory for department usage viewers", () => {
    expect(USER_DIRECTORY_PERMISSIONS).toContain("view_department_usage")
  })
})

describe("gateway budget and reservation health audiences", () => {
  it("lets budget managers read the budget policies they can change", () => {
    expect(holdsAny({ manage_usage: true }, GATEWAY_BUDGET_READ_PERMISSIONS)).toBe(true)
    expect(holdsAny({ view_all_usage: true }, GATEWAY_BUDGET_READ_PERMISSIONS)).toBe(true)
    expect(holdsAny({ view_department_usage: true }, GATEWAY_BUDGET_READ_PERMISSIONS)).toBe(false)
  })

  it("keeps tenant-wide reservation health to tenant-wide usage viewers", () => {
    expect(holdsAny({ manage_usage: true }, RESERVATION_HEALTH_PERMISSIONS)).toBe(false)
    expect(holdsAny({ manage_departments: true }, RESERVATION_HEALTH_PERMISSIONS)).toBe(true)
  })
})
