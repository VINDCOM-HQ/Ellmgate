import { describe, expect, it } from "bun:test"
import {
  auditCallerKey,
  auditEnrollmentKey,
  DEVICE_BOUND_ELSEWHERE_CODE,
  deviceAuditScope,
  deviceBoundElsewhereError,
  isBoundElsewhere,
} from "./agent-audit-binding"

const TENANT = "a0000000-0000-4000-8000-000000000001"
const OTHER_TENANT = "f0000000-0000-4000-8000-00000000000f"

describe("auditCallerKey", () => {
  it("is a stable SHA-256 of the tenant, subject space and subject that does not reveal the subject", () => {
    const key = auditCallerKey({ tenantId: TENANT, userId: "subject-1", subjectSpace: "idp" })
    expect(key).toMatch(/^[0-9a-f]{64}$/)
    expect(key).toBe(auditCallerKey({ tenantId: TENANT, userId: "subject-1", subjectSpace: "idp" }))
    expect(key).not.toContain("subject-1")
  })

  it("differs by subject, subject space and tenant", () => {
    const base = auditCallerKey({ tenantId: TENANT, userId: "subject-1", subjectSpace: "idp" })
    expect(auditCallerKey({ tenantId: TENANT, userId: "subject-2", subjectSpace: "idp" })).not.toBe(base)
    expect(auditCallerKey({ tenantId: TENANT, userId: "subject-1", subjectSpace: "console" })).not.toBe(base)
    expect(auditCallerKey({ tenantId: OTHER_TENANT, userId: "subject-1", subjectSpace: "idp" })).not.toBe(base)
  })
})

describe("auditEnrollmentKey", () => {
  it("names the device activation first, then the user key, then none", () => {
    const userKey = { key: { id: "key-1" } }
    expect(auditEnrollmentKey({ activation: { id: "act-1" }, userKey })).toBe("activation:act-1")
    expect(auditEnrollmentKey({ activation: null, userKey })).toBe("user-key:key-1")
    expect(auditEnrollmentKey({ activation: null, userKey: null })).toBe("none")
  })
})

describe("device binding", () => {
  const scope = deviceAuditScope({ tenantId: TENANT, userId: "subject-1" }, { activation: null, userKey: null })

  it("binds an unused device to the first caller and accepts that caller again", () => {
    expect(isBoundElsewhere(null, scope)).toBe(false)
    expect(isBoundElsewhere(scope.caller, scope)).toBe(false)
  })

  it("refuses a device bound to another caller with a 403", () => {
    const other = auditCallerKey({ tenantId: TENANT, userId: "subject-2" })
    expect(isBoundElsewhere(other, scope)).toBe(true)
    const error = deviceBoundElsewhereError()
    expect(error.status).toBe(403)
    expect(error.code).toBe(DEVICE_BOUND_ELSEWHERE_CODE)
  })
})
