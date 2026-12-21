import { beforeEach, describe, expect, it, mock } from "bun:test"
import { HOME_TENANT_ID, createFakeDb } from "#lib/server/route-access.test-fixture.ts"

const USER_ID = "b1000000-0000-4000-8000-0000000000a7"
const FINANCE = "d1000000-0000-4000-8000-0000000000a7"

const fake = createFakeDb({ audit_trail: [] })
const state: { signingFails: boolean; reported: string[] } = { signingFails: false, reported: [] }

mock.module("#db", () => ({ db: fake.db }))
import * as actualSigning from "#lib/server/audit-signing.ts"
mock.module("#lib/server/audit-signing.ts", () => ({
  ...actualSigning,
  signAuditRow: async <T extends object>(row: T) => {
    if (state.signingFails) throw new Error("signing key unavailable")
    return { ...row, signature: "sig", signedAt: new Date(0) }
  },
  reportAuditWriteFailure: (context: string) => {
    state.reported.push(context)
  },
}))

const { auditDepartmentIdpRule } = await import("./department-idp-rule-audit")

beforeEach(() => {
  fake.writes.length = 0
  state.signingFails = false
  state.reported = []
})

describe("auditDepartmentIdpRule", () => {
  it("writes a signed audit trail row naming the person, the department and the rule source", async () => {
    await auditDepartmentIdpRule({
      tenantId: HOME_TENANT_ID,
      userId: USER_ID,
      action: "department_idp_rule_revoked",
      departmentId: FINANCE,
    })
    expect(fake.writes).toHaveLength(1)
    expect(fake.writes[0]).toMatchObject({
      op: "insert",
      table: "audit_trail",
      values: {
        tenantId: HOME_TENANT_ID,
        action: "department_idp_rule_revoked",
        resource: "user_department_membership",
        resourceId: USER_ID,
        details: { userId: USER_ID, departmentId: FINANCE, source: "idp_rule" },
        signature: "sig",
      },
    })
  })

  it("reports a failed write instead of throwing", async () => {
    state.signingFails = true
    await expect(
      auditDepartmentIdpRule({
        tenantId: HOME_TENANT_ID,
        userId: USER_ID,
        action: "department_idp_rule_failed",
        departmentId: null,
      }),
    ).resolves.toBeUndefined()
    expect(state.reported).toEqual(["department_idp_rule"])
    expect(fake.writes).toEqual([])
  })
})
