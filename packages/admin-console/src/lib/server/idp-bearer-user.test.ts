import { describe, expect, it } from "bun:test"
import { upsertIdpBearerUserWith, type IdpBearerUser } from "./idp-bearer-user"

const TENANT = "c0000000-0000-4000-8000-000000000001"
const USER = "c0000000-0000-4000-8000-0000000000c1"

function recorder(existing: boolean, department: string | null) {
  const calls: { kind: string; value: unknown }[] = []
  return {
    calls,
    deps: {
      insertNew: async (user: IdpBearerUser) => {
        calls.push({ kind: "insert", value: user.subject })
        return existing ? undefined : { id: USER }
      },
      refresh: async (user: IdpBearerUser) => {
        calls.push({ kind: "refresh", value: user.subject })
      },
      departmentFor: async (_tenantId: string, groups: readonly string[]) => {
        calls.push({ kind: "department", value: [...groups] })
        return department
      },
      assign: async (input: unknown) => {
        calls.push({ kind: "assign", value: input })
      },
    },
  }
}

const SIGNED_IN: IdpBearerUser = {
  tenantId: TENANT,
  subject: "00u1okta-subject",
  email: "member@idp.example",
  displayName: "Member",
  groups: ["finance"],
}

describe("upsertIdpBearerUserWith", () => {
  it("gives a user the bearer provisions for the first time the department its groups map to", async () => {
    const { calls, deps } = recorder(false, "d-finance")
    await upsertIdpBearerUserWith(SIGNED_IN, deps)
    expect(calls).toEqual([
      { kind: "insert", value: "00u1okta-subject" },
      { kind: "department", value: ["finance"] },
      { kind: "assign", value: { tenantId: TENANT, userId: USER, departmentId: "d-finance", source: "idp_rule" } },
    ])
  })

  it("only refreshes a user that already exists, so a later request never moves their department", async () => {
    const { calls, deps } = recorder(true, "d-finance")
    await upsertIdpBearerUserWith(SIGNED_IN, deps)
    expect(calls).toEqual([
      { kind: "insert", value: "00u1okta-subject" },
      { kind: "refresh", value: "00u1okta-subject" },
    ])
  })

  it("assigns nothing for a new user whose groups match no rule or who has no groups", async () => {
    const unmatched = recorder(false, null)
    await upsertIdpBearerUserWith(SIGNED_IN, unmatched.deps)
    expect(unmatched.calls.map((call) => call.kind)).toEqual(["insert", "department"])
    const ungrouped = recorder(false, "d-finance")
    await upsertIdpBearerUserWith({ ...SIGNED_IN, groups: [] }, ungrouped.deps)
    expect(ungrouped.calls.map((call) => call.kind)).toEqual(["insert"])
  })
})
