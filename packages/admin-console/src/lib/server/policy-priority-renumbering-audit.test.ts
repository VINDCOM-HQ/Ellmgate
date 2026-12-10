import { describe, expect, it } from "bun:test"
import {
  auditPolicyPriorityRenumbering,
  renumberingAuditRow,
  type Renumbered,
  type RenumberingAuditRuntime,
} from "./policy-priority-renumbering-audit"

const TENANT_A = "a0000000-0000-4000-8000-000000000001"
const TENANT_B = "b0000000-0000-4000-8000-000000000002"

const entry = (
  id: string,
  tenantId: string,
  policyId: string,
  fromPriority: number,
  toPriority: number,
): Renumbered => ({
  id,
  tenantId,
  policyId,
  fromPriority,
  toPriority,
})

function runtime(pending: Renumbered[], failFor: string | null = null, failMarkFor: string | null = null) {
  const audits: { tenantId: string; policies: string[] }[] = []
  const marked: string[][] = []
  const scopes: string[] = []
  const scope = { tenant: null as string | null }
  const run: RenumberingAuditRuntime = {
    pending: async () => pending,
    inTenant: async (tenantId, work) => {
      scopes.push(tenantId)
      const committedAudits = audits.length
      const committedMarks = marked.length
      scope.tenant = tenantId
      try {
        return await work()
      } catch (error) {
        audits.length = committedAudits
        marked.length = committedMarks
        throw error
      } finally {
        scope.tenant = null
      }
    },
    audit: async (tenantId, renumbered) => {
      if (scope.tenant !== tenantId) throw new Error("audit written outside the tenant scope")
      if (tenantId === failFor) throw new Error("audit unavailable")
      audits.push({ tenantId, policies: renumbered.map((row) => row.policyId) })
    },
    markAudited: async (tenantId, ids) => {
      if (scope.tenant !== tenantId) throw new Error("marked outside the tenant scope")
      marked.push([...ids])
      if (tenantId === failMarkFor) throw new Error("mark unavailable")
    },
  }
  return { run, audits, marked, scopes }
}

describe("auditing the priority renumbering of the upgrade", () => {
  it("writes one system audit entry per tenant naming every renumbered policy, then marks them audited", async () => {
    const { run, audits, marked } = runtime([
      entry("r1", TENANT_A, "p1", 0, 1),
      entry("r2", TENANT_A, "p2", 0, 2),
      entry("r3", TENANT_B, "p3", 4, 5),
    ])
    await auditPolicyPriorityRenumbering(run)
    expect(audits).toEqual([
      { tenantId: TENANT_A, policies: ["p1", "p2"] },
      { tenantId: TENANT_B, policies: ["p3"] },
    ])
    expect(marked).toEqual([["r1", "r2"], ["r3"]])
  })

  it("writes each tenant's audit entry and its marks in one tenant-scoped transaction", async () => {
    const { run, audits, marked, scopes } = runtime(
      [entry("r1", TENANT_A, "p1", 0, 1), entry("r3", TENANT_B, "p3", 4, 5)],
      null,
      TENANT_A,
    )
    await auditPolicyPriorityRenumbering(run)
    expect(scopes).toEqual([TENANT_A, TENANT_B])
    expect(audits).toEqual([{ tenantId: TENANT_B, policies: ["p3"] }])
    expect(marked).toEqual([["r3"]])
  })

  it("leaves a tenant unaudited for the next start when its entry cannot be written", async () => {
    const { run, audits, marked } = runtime(
      [entry("r1", TENANT_A, "p1", 0, 1), entry("r3", TENANT_B, "p3", 4, 5)],
      TENANT_A,
    )
    await auditPolicyPriorityRenumbering(run)
    expect(audits).toEqual([{ tenantId: TENANT_B, policies: ["p3"] }])
    expect(marked).toEqual([["r3"]])
  })

  it("records who, what and the before and after priority of each policy", () => {
    const row = renumberingAuditRow(TENANT_A, [entry("r1", TENANT_A, "p1", 0, 1)])
    expect(row).toMatchObject({
      tenantId: TENANT_A,
      actorId: "00000000-0000-0000-0000-000000000000",
      action: "policy.priorities_renumbered",
      resource: "policies",
      details: { migration: "0298_policy_priority_order", renumbered: [{ policyId: "p1", from: 0, to: 1 }] },
    })
  })
})
