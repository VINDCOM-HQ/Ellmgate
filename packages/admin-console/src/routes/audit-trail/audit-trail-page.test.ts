import { describe, expect, it, mock } from "bun:test"
import { render } from "svelte/server"
import { registerSvelteSsr } from "../../../test-support/svelte-ssr.ts"
import {
  canVerifyAuditTrail,
  chainBreakText,
  chainReportTitle,
  devicesWithGaps,
  gapRangeText,
  gapSummaryText,
  readAuditGaps,
  readChainReport,
} from "#lib/components/audit/audit-trail-view.ts"

registerSvelteSsr()

const appPage: { data: Record<string, unknown>; url: URL } = {
  data: {},
  url: new URL("http://localhost/audit-trail"),
}

mock.module("$app/state", () => ({ page: appPage }))
mock.module("$app/navigation", () => ({ refreshAll: async () => {}, goto: async () => {} }))
mock.module("#lib/stores/toast.svelte.ts", () => ({ addToast: () => {} }))

const { default: AuditTrailPage } = await import("./+page.svelte")

const REPORT = {
  ok: true,
  chainStarted: true,
  checkedRows: 12,
  firstSeq: 1,
  lastSeq: 12,
  headHash: "ab12",
  prunedThroughSeq: 0,
  preChainRows: 0,
  unchainedRows: 0,
  triggerEnabled: true,
  signaturesChecked: 12,
  brokenAt: null,
  verifiedAt: "2026-11-28T00:00:00.000Z",
}

function pageFor(permissionFlags: Readonly<Record<string, boolean>>): string {
  appPage.data = { permissionFlags }
  return render(AuditTrailPage).body
}

describe("audit trail chain verification", () => {
  it("offers Verify audit trail only to manage_security, not to an audit reader", () => {
    expect(canVerifyAuditTrail({ manage_security: true })).toBe(true)
    expect(canVerifyAuditTrail({ view_audit_trail: true })).toBe(false)
    expect(pageFor({ view_audit_trail: true, manage_security: true })).toContain("Verify audit trail")
    expect(pageFor({ view_audit_trail: true })).not.toContain("Verify audit trail")
  })

  it("reports a verified chain and names the first broken link of a failed one", () => {
    const verified = readChainReport({ data: REPORT })
    expect(verified).not.toBeNull()
    if (verified) expect(chainReportTitle(verified)).toBe("Audit trail verified")
    const broken = readChainReport({
      data: { ...REPORT, ok: false, brokenAt: { kind: "row_hash_mismatch", seq: 7, id: "row-7", createdAt: null } },
    })
    expect(broken).not.toBeNull()
    if (!broken?.brokenAt) return
    expect(chainReportTitle(broken)).toBe("Audit trail verification failed")
    expect(chainBreakText(broken.brokenAt)).toBe(
      "First broken link: A row was changed after it was written at sequence 7.",
    )
  })

  it("shows nothing for a verification reply outside the contract", () => {
    expect(readChainReport({ data: { ok: true } })).toBeNull()
    expect(readChainReport(null)).toBeNull()
  })
})

describe("audit trail gap detection", () => {
  it("reports the gap ranges per device, leaving out devices without gaps", () => {
    const gaps = readAuditGaps({
      data: {
        summary: { deviceCount: 2, gapCount: 1, missingEventCount: 3 },
        devices: [
          { deviceId: "device-a", gaps: [{ missingFrom: 4, missingTo: 6, missingCount: 3 }] },
          { deviceId: "device-b", gaps: [] },
        ],
        truncated: false,
      },
    })
    expect(gaps).not.toBeNull()
    if (!gaps) return
    expect(gapSummaryText(gaps)).toBe("1 gap ranges across 2 devices (3 missing agent audit events).")
    expect(devicesWithGaps(gaps).map((device) => device.deviceId)).toEqual(["device-a"])
    const first = devicesWithGaps(gaps)[0]?.gaps[0]
    expect(first ? gapRangeText(first) : "").toBe("Missing sequences 4 to 6 (3 events)")
  })

  it("says when only the first devices and gap ranges are listed", () => {
    const gaps = readAuditGaps({
      data: { summary: { deviceCount: 500, gapCount: 900, missingEventCount: 4000 }, devices: [], truncated: true },
    })
    expect(gaps ? gapSummaryText(gaps) : "").toContain("Only the first devices and gap ranges are listed below.")
  })
})

describe("audit trail device reporting and destinations", () => {
  function pageWith(data: Record<string, unknown>): string {
    appPage.data = data
    return render(AuditTrailPage).body
  }

  it("shows the device reporting card to every audit reader", () => {
    const body = pageWith({ permissionFlags: { view_audit_trail: true } })
    expect(body).toContain("Device reporting")
    expect(body).toContain("Loading device reporting...")
  })

  it("shows the licence note on the destinations card without the audit export licence", () => {
    const body = pageWith({
      permissionFlags: { view_audit_trail: true, manage_security: true },
      licenseFeatureAccess: { auditTrail: "available", auditExport: "needs_enterprise" },
    })
    expect(body).toContain("Audit destinations")
    expect(body).toContain("Audit export to the OS log")
    expect(body).not.toContain("Loading audit destinations...")
  })

  it("loads the destinations when the audit export licence is active", () => {
    const body = pageWith({
      permissionFlags: { view_audit_trail: true },
      licenseFeatureAccess: { auditTrail: "available", auditExport: "available" },
    })
    expect(body).toContain("Loading audit destinations...")
  })
})
