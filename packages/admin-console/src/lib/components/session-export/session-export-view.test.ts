import { describe, expect, it } from "bun:test"
import { SessionExport } from "@vindcom/platform-core/schemas/session-export"
import {
  ADMIN_CONTENT_ACCESS_OPTIONS,
  chatDownloadAllowed,
  exportDetailActions,
  exportListScopes,
  maxTtlLimitDays,
  policyPurposes,
  policyReadOnly,
  readAdminContentAccess,
} from "./session-export-view"
import type { ExportSummaryView } from "./types"

const admin = { isAdmin: true, enterprise: false, dataProtection: false }
const member = { isAdmin: false, enterprise: false, dataProtection: false }
const enterpriseAdmin = { isAdmin: true, enterprise: true, dataProtection: true }

type DetailInput = Pick<ExportSummaryView, "legalHold" | "status" | "permissions">

function detail(overrides: Partial<ExportSummaryView["permissions"]> = {}, legalHold = false): DetailInput {
  return {
    legalHold,
    status: "live",
    permissions: {
      via: "admin",
      readContent: false,
      update: false,
      revoke: false,
      delete: false,
      legalHold: false,
      accessLog: false,
      ...overrides,
    },
  }
}

describe("session export policy panel", () => {
  it("lets only an administrator change the policy", () => {
    expect(policyReadOnly(admin)).toBe(false)
    expect(policyReadOnly(member)).toBe(true)
  })

  it("offers the archive purpose and expiry beyond 90 days only with Enterprise", () => {
    expect(policyPurposes(admin)).toEqual(["colleague", "support"])
    expect(maxTtlLimitDays(admin)).toBe(90)
    expect(maxTtlLimitDays(admin)).toBe(SessionExport.LIMITS.communityMaxTtlDays)
    expect(policyPurposes(enterpriseAdmin)).toEqual(["colleague", "support", "archive"])
    expect(maxTtlLimitDays(enterpriseAdmin)).toBe(SessionExport.LIMITS.archiveMaxTtlDays)
  })

  it("offers both administrator content access levels and reads anything else as support and legal hold only", () => {
    expect(ADMIN_CONTENT_ACCESS_OPTIONS.map((option) => option.value)).toEqual(["full", "support_and_hold_only"])
    expect(readAdminContentAccess("full")).toBe("full")
    expect(readAdminContentAccess("support_and_hold_only")).toBe("support_and_hold_only")
    expect(readAdminContentAccess("everything")).toBe("support_and_hold_only")
  })

  it("shows chat downloads as allowed unless the policy switches them off", () => {
    expect(chatDownloadAllowed(SessionExport.DEFAULT_POLICY)).toBe(true)
    expect(chatDownloadAllowed({})).toBe(true)
    expect(chatDownloadAllowed({ ownerCanDownload: false })).toBe(false)
  })
})

describe("session export list", () => {
  it("lists every export under All only for an administrator", () => {
    expect(exportListScopes(true)).toEqual(["mine", "shared", "all"])
    expect(exportListScopes(false)).toEqual(["mine", "shared"])
  })
})

describe("session export detail actions", () => {
  it("loads the transcript only when the server grants content access", () => {
    expect(exportDetailActions(detail({ readContent: true })).readContent).toBe(true)
    expect(exportDetailActions(detail({ readContent: false, via: "admin" })).readContent).toBe(false)
  })

  it("offers placing and releasing a legal hold only to callers the server lets hold", () => {
    expect(exportDetailActions(detail({ legalHold: true })).legalHold).toEqual({
      label: "Place legal hold",
      hold: true,
    })
    expect(exportDetailActions(detail({ legalHold: true }, true)).legalHold).toEqual({
      label: "Release legal hold",
      hold: false,
    })
    expect(exportDetailActions(detail({ legalHold: false }, true)).legalHold).toBeNull()
  })

  it("offers delete only when the server allows it, so a held export cannot be deleted from the page", () => {
    expect(exportDetailActions(detail({ delete: false, legalHold: true }, true)).delete).toBe(false)
    expect(exportDetailActions(detail({ delete: true })).delete).toBe(true)
  })

  it("never offers revoke for an export that is already revoked", () => {
    expect(exportDetailActions({ ...detail({ revoke: true }), status: "revoked" }).revoke).toBe(false)
    expect(exportDetailActions(detail({ revoke: true })).revoke).toBe(true)
  })
})
