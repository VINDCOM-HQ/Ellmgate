import { describe, expect, it } from "bun:test"
import type { ShareAudienceResponse } from "@vindcom/platform-core/gateway-api/schemas.gen"
import {
  buildShareRequest,
  canSubmit,
  formatExpiry,
  isSelected,
  setIncludeSubDepartments,
  shareErrorMessage,
  toggleEntry,
  ttlLabel,
  ttlOptions,
  userLabel,
  type AudienceEntry,
} from "./share-form"
import { sharedViewOutcome } from "./shared-view-outcome"

const USER = "0f1e2d3c-4b5a-4968-8776-655443322110"
const ROLE = "1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d"
const DEPT = "2b3c4d5e-6f7a-4b8c-9d0e-1f2a3b4c5d6e"

const policy: ShareAudienceResponse["policy"] = {
  enabled: true,
  defaultTtlDays: 30,
  maxTtlDays: 90,
  allowedPurposes: ["colleague", "support"],
  audience: { users: true, roles: true, departments: true, includeSubDepartments: true },
  supportRoleIds: [],
  ownerCanDownload: true,
}

const user: AudienceEntry = { kind: "users", id: USER, label: "Bea", includeSubDepartments: false }
const role: AudienceEntry = { kind: "roles", id: ROLE, label: "Support", includeSubDepartments: false }
const dept: AudienceEntry = { kind: "departments", id: DEPT, label: "Finance", includeSubDepartments: false }

describe("share form", () => {
  it("offers only expiries within the policy maximum, including the default", () => {
    const options = ttlOptions(policy)
    expect(options.every((days) => days <= 90)).toBe(true)
    expect(options).toContain(30)
    expect(options).toContain(90)
    expect(ttlOptions({ ...policy, defaultTtlDays: 45, maxTtlDays: 45 })).toContain(45)
  })

  it("labels expiries in days and years", () => {
    expect(ttlLabel(1)).toBe("1 day")
    expect(ttlLabel(30)).toBe("30 days")
    expect(ttlLabel(365)).toBe("1 year")
    expect(ttlLabel(3650)).toBe("10 years")
  })

  it("toggles entries immutably", () => {
    const empty: readonly AudienceEntry[] = []
    const added = toggleEntry(empty, user)
    expect(empty).toHaveLength(0)
    expect(isSelected(added, "users", USER)).toBe(true)
    expect(toggleEntry(added, user)).toHaveLength(0)
  })

  it("builds a validated request with all three audience kinds", () => {
    const selection = setIncludeSubDepartments([user, role, dept], DEPT, true)
    expect(buildShareRequest(selection, 14, "colleague")).toEqual({
      grants: { users: [USER], roles: [ROLE], departments: [{ id: DEPT, includeSubDepartments: true }] },
      ttlDays: 14,
      purpose: "colleague",
    })
  })

  it("keeps only roles for a support share and allows an empty support audience", () => {
    expect(buildShareRequest([user, role], 7, "support").grants).toEqual({ users: [], roles: [ROLE], departments: [] })
    expect(canSubmit([], "support")).toBe(true)
    expect(canSubmit([], "colleague")).toBe(false)
  })

  it("refuses an out-of-range expiry", () => {
    expect(() => buildShareRequest([user], 0, "colleague")).toThrow()
  })

  it("maps gateway statuses to plain messages and fails closed on outages", () => {
    expect(shareErrorMessage(403)).toContain("turned off")
    expect(shareErrorMessage(502)).toContain("nothing was shared")
    expect(shareErrorMessage(null)).toContain("Try again")
  })

  it("labels people by name and email", () => {
    expect(userLabel({ id: USER, displayName: "Bea", email: "bea@example.test" })).toBe("Bea (bea@example.test)")
    expect(userLabel({ id: USER, displayName: " ", email: "bea@example.test" })).toBe("bea@example.test")
  })

  it("describes expiry relative to now", () => {
    const now = new Date("2026-10-01T00:00:00Z")
    expect(formatExpiry("2026-10-08T00:00:00Z", now)).toContain("in 7 days")
    expect(formatExpiry("2026-09-01T00:00:00Z", now)).toContain("expired")
    expect(formatExpiry("garbage", now)).toBe("unknown")
  })
})

describe("shared view outcome", () => {
  it("treats 404 as not available and everything else as a closed failure", () => {
    expect(sharedViewOutcome({ status: 404 })).toEqual({ kind: "unavailable" })
    expect(sharedViewOutcome({ status: 502 })).toEqual({ kind: "error", status: 502 })
    expect(sharedViewOutcome({ status: null })).toEqual({ kind: "error", status: null })
  })
})
