import { describe, expect, it, mock } from "bun:test"
import * as actualLicence from "#lib/server/identity-provider-licence.ts"

mock.module("#lib/server/identity-provider-licence.ts", () => ({
  ...actualLicence,
  deploymentLicensesIdentityProvider: async () => {
    throw new Error("database unavailable")
  },
}))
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
      applyRules: async (input: { tenantId: string; userId: string; groupIds: readonly string[] }) => {
        calls.push({ kind: "rules", value: { ...input, groupIds: [...input.groupIds] } })
        return department === null ? ("no_rule" as const) : ("assigned" as const)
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
  it("refuses a reserved integration identity before touching its row", async () => {
    const { calls, deps } = recorder(true, null)
    await expect(upsertIdpBearerUserWith({ ...SIGNED_IN, subject: `integration:${USER}` }, deps)).rejects.toMatchObject(
      { status: 403 },
    )
    expect(calls).toEqual([])
  })
  it("gives a user the bearer provisions for the first time the department its groups map to", async () => {
    const { calls, deps } = recorder(false, "d-finance")
    await upsertIdpBearerUserWith(SIGNED_IN, deps)
    expect(calls).toEqual([
      { kind: "insert", value: "00u1okta-subject" },
      { kind: "rules", value: { tenantId: TENANT, userId: USER, groupIds: ["finance"] } },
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
    expect(unmatched.calls.map((call) => call.kind)).toEqual(["insert", "rules"])
    const ungrouped = recorder(false, "d-finance")
    await upsertIdpBearerUserWith({ ...SIGNED_IN, groups: [] }, ungrouped.deps)
    expect(ungrouped.calls.map((call) => call.kind)).toEqual(["insert"])
  })
})

describe("upsertIdpBearerUser department rules", () => {
  it("still provisions the user when the department rule lookup fails", async () => {
    const { applyIdpDepartmentRules } = await import("#lib/server/department-utils.ts")
    const { deps } = recorder(false, null)
    await expect(
      upsertIdpBearerUserWith(SIGNED_IN, { ...deps, applyRules: applyIdpDepartmentRules }),
    ).resolves.toBeUndefined()
  })
})
