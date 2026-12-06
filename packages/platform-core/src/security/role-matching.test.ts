import { describe, expect, it } from "bun:test"
import { resolveRoleApplicability, roleIsIneligibleForTenantDefault, roleIsReviewedAccess } from "./role-matching"

describe("reviewed access permissions", () => {
  it.each([
    "view_audit_trail",
    "view_fleet",
    "view_all_usage",
    "view_operational_logs",
    "view_configuration",
    "view_observability_content",
  ])("treats %s as reviewed access that cannot sit on a tenant default role", (permission) => {
    const role = { permissions: { [permission]: true } }
    expect(roleIsReviewedAccess(role)).toBe(true)
    expect(roleIsIneligibleForTenantDefault(role)).toBe(true)
  })

  it("never lets everyone read conversation content through a tenant default role", () => {
    const role = { applicability: "tenant_default", permissions: { use_agent: true, view_observability_content: true } }
    expect(resolveRoleApplicability(role)).toBe("invalid")
  })

  it("keeps ordinary agent permissions eligible for a tenant default role", () => {
    expect(roleIsIneligibleForTenantDefault({ permissions: { use_agent: true, use_tools: true } })).toBe(false)
  })
})
