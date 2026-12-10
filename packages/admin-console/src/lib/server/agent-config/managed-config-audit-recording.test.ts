import { describe, expect, it } from "bun:test"
import { License } from "@vindcom/platform-core/schemas/license"
import type { AuditDestinationsModule } from "@vindcom/platform-core/enterprise-contracts/audit-trail"
import { EnterpriseEditionRequired } from "#lib/server/enterprise/errors.ts"
import {
  auditRecordingEtagPart,
  resolveAuditRecording,
  type AuditDestinationsLoader,
} from "./managed-config-audit-recording"

const TENANT = "a1000000-0000-4000-8000-000000000001"
const GROUP = "d1000000-0000-4000-8000-0000000000e1"

function licence(flags: { auditTrail?: boolean; auditExport?: boolean }) {
  return { features: { ...License.UNLICENSED_FEATURES, ...flags } }
}

function destinations(destination: "both" | "os_log" | "console") {
  const resolved: Array<string | null> = []
  const module: AuditDestinationsModule = {
    read: async () => ({ default: "both", overrides: [], groups: [] }),
    replace: async () => ({ before: { default: "both", overrides: [] }, after: { default: "both", overrides: [] } }),
    resolve: async (_tenantId, groupId) => {
      resolved.push(groupId)
      return destination
    },
    etagPart: async () => "policy-1",
  }
  const load: AuditDestinationsLoader = async () => module
  return { load, resolved }
}

const absent: AuditDestinationsLoader = async () => {
  throw new EnterpriseEditionRequired()
}

describe("resolveAuditRecording", () => {
  it("tells a Community device to record decisions to the console, with no destination", async () => {
    const { load, resolved } = destinations("os_log")
    const result = await resolveAuditRecording(TENANT, licence({}), GROUP, load)
    expect(result.managed).toEqual({ detail: "decisions" })
    expect(resolved).toEqual([])
  })

  it("asks for full detail only with the Audit Trail licence", async () => {
    const result = await resolveAuditRecording(TENANT, licence({ auditTrail: true }), null, absent)
    expect(result.managed).toEqual({ detail: "full" })
  })

  it("delivers the destination resolved for the device's group under the audit export licence", async () => {
    const { load, resolved } = destinations("os_log")
    const result = await resolveAuditRecording(TENANT, licence({ auditTrail: true, auditExport: true }), GROUP, load)
    expect(result.managed).toEqual({ detail: "full", destination: "os_log" })
    expect(result.etagPart).toBe("full:os_log:policy-1")
    expect(resolved).toEqual([GROUP])
  })

  it("sends no destination when the Enterprise module is absent", async () => {
    const result = await resolveAuditRecording(TENANT, licence({ auditExport: true }), GROUP, absent)
    expect(result.managed).toEqual({ detail: "decisions" })
  })

  it("does not hide a failure other than a missing edition", async () => {
    const failing: AuditDestinationsLoader = async () => {
      throw new Error("database unavailable")
    }
    await expect(resolveAuditRecording(TENANT, licence({ auditExport: true }), GROUP, failing)).rejects.toThrow(
      "database unavailable",
    )
  })
})

describe("auditRecordingEtagPart", () => {
  it("moves with the detail, the destination and the stored policy", () => {
    const base = auditRecordingEtagPart({ detail: "decisions" })
    expect(base).toBe("decisions:none:")
    expect(auditRecordingEtagPart({ detail: "full" })).not.toBe(base)
    expect(auditRecordingEtagPart({ detail: "decisions", destination: "both" }, "p")).not.toBe(
      auditRecordingEtagPart({ detail: "decisions", destination: "console" }, "p"),
    )
    expect(auditRecordingEtagPart({ detail: "full", destination: "both" }, "p1")).not.toBe(
      auditRecordingEtagPart({ detail: "full", destination: "both" }, "p2"),
    )
  })
})
