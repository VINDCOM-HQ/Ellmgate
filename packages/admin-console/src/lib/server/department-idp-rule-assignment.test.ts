import { beforeEach, describe, expect, it, mock } from "bun:test"
import { getTableName, type Table } from "drizzle-orm"
import { HOME_TENANT_ID, createFakeDb } from "#lib/server/route-access.test-fixture.ts"
import { ReservedGroups } from "@vindcom/platform-core/security/reserved-groups"
import { Department } from "@vindcom/platform-core/schemas/department"
import { DepartmentIdpRules } from "#lib/department-idp-rules.ts"

const USER_ID = "b1000000-0000-4000-8000-0000000000a1"
const IDP_SUBJECT = "idp-subject-1"
const FINANCE = "d1000000-0000-4000-8000-000000000001"
const SALES = "d1000000-0000-4000-8000-000000000002"
const ARCHIVED = "d1000000-0000-4000-8000-000000000003"
const LEGAL = "d1000000-0000-4000-8000-000000000004"
const EARLIER = new Date("2026-01-01T00:00:00Z")

type Row = Record<string, unknown>

function rule(idpGroupId: string, departmentId: string, priority: number, enabled = true): Row {
  return { id: crypto.randomUUID(), tenantId: HOME_TENANT_ID, departmentId, idpGroupId, priority, enabled }
}

function membership(departmentId: string, source: string): Row {
  return {
    id: crypto.randomUUID(),
    tenantId: HOME_TENANT_ID,
    userId: USER_ID,
    departmentId,
    isPrimary: true,
    effectiveFrom: EARLIER,
    effectiveTo: null,
    source,
  }
}

const tables: Record<string, Row[]> = {}
const fake = createFakeDb(tables)
const state: {
  licensed: boolean
  licenceChecks: number
  failingTable: string | null
  inserted: boolean
  ruleInsertError: unknown
  transactions: number
  locks: string[]
  sequence: string[]
} = {
  licensed: true,
  licenceChecks: 0,
  failingTable: null,
  inserted: false,
  ruleInsertError: null,
  transactions: 0,
  locks: [],
  sequence: [],
}
const warnings: string[] = []

function seed(next: { rules?: Row[]; memberships?: Row[] }): void {
  tables.department = [
    { id: FINANCE, tenantId: HOME_TENANT_ID, status: "active" },
    { id: SALES, tenantId: HOME_TENANT_ID, status: "active" },
    { id: LEGAL, tenantId: HOME_TENANT_ID, status: "active" },
    { id: ARCHIVED, tenantId: HOME_TENANT_ID, status: "archived" },
  ]
  tables.user = [{ id: USER_ID, tenantId: HOME_TENANT_ID, idpUserId: IDP_SUBJECT }]
  tables.department_idp_rule = next.rules ?? []
  tables.user_department_membership = next.memberships ?? []
}

function failingSelect(table: Table): never {
  throw new Error(`database unavailable reading ${getTableName(table)}`)
}

function lockRecording(chain: Record<string, unknown>, table: Table, inTransaction: boolean) {
  const recorded = chain
  recorded.for = (mode: string) => {
    state.locks.push(`${getTableName(table)}:${mode}:${inTransaction ? "transaction" : "outside"}`)
    state.sequence.push(`lock:${getTableName(table)}`)
    return recorded
  }
  return recorded
}

function testDb(inTransaction = false): ReturnType<typeof fake.db> {
  const real = fake.db()
  return {
    ...real,
    select: (projection?: Record<string, unknown>) => ({
      from: (table: Table) =>
        state.failingTable === getTableName(table)
          ? failingSelect(table)
          : lockRecording(real.select(projection).from(table), table, inTransaction),
    }),
    transaction: async <T>(run: (tx: ReturnType<typeof fake.db>) => Promise<T>): Promise<T> => {
      state.transactions += 1
      return run(testDb(true))
    },
    insert: (table: Table) =>
      state.ruleInsertError !== null && getTableName(table) === "department_idp_rule"
        ? { values: () => ({ returning: () => Promise.reject(state.ruleInsertError) }) }
        : getTableName(table) === "user"
          ? {
              values: () => ({
                onConflictDoNothing: () => ({
                  returning: async () => (state.inserted ? [{ id: USER_ID }] : []),
                }),
              }),
            }
          : real.insert(table),
  }
}

mock.module("#db", () => ({ db: testDb }))
import * as actualClock from "@vindcom/admin-console-core/clock"
const clockModule = { ...actualClock }
const FIXED_NOW_MS = Date.parse("2026-06-01T00:00:00Z")
mock.module("@vindcom/admin-console-core/clock", () => ({
  ...clockModule,
  nowMs: () => {
    state.sequence.push("clock")
    return FIXED_NOW_MS
  },
}))
const audited: Array<{ action: string; userId: string; details: Record<string, unknown> }> = []
import * as actualRuleAudit from "#lib/server/department-idp-rule-audit.ts"
mock.module("#lib/server/department-idp-rule-audit.ts", () => ({
  ...actualRuleAudit,
  auditDepartmentIdpRule: async (entry: actualRuleAudit.DepartmentIdpRuleAuditEntry) => {
    const row = actualRuleAudit.departmentIdpRuleAuditRow(entry)
    audited.push({ action: row.action, userId: entry.userId, details: row.details })
  },
}))
mock.module("#lib/server/identity-provider-licence.ts", () => ({
  deploymentLicensesIdentityProvider: async () => {
    state.licenceChecks += 1
    return state.licensed
  },
}))
mock.module("#lib/server/server-logger.ts", () => ({
  logger: {
    info: () => {},
    debug: () => {},
    error: () => {},
    warn: (message: string) => {
      warnings.push(message)
    },
  },
}))

const {
  applyIdpDepartmentRules,
  assignIdpRuleDepartment,
  assignPrimaryDepartment,
  createIdpRule,
  resolveDepartmentFromIdpGroups,
} = await import("./department-utils")
const { applyProvisioningDepartmentRules, ensureUser } = await import("./auto-provision")

function membershipWrites() {
  return fake.writes.filter((write) => write.table === "user_department_membership")
}

function insertedMembership(): Row | undefined {
  const write = membershipWrites().find((entry) => entry.op === "insert")
  return write?.values as Row | undefined
}

beforeEach(() => {
  fake.writes.length = 0
  warnings.length = 0
  state.licensed = true
  state.licenceChecks = 0
  state.failingTable = null
  state.inserted = false
  state.ruleInsertError = null
  state.transactions = 0
  state.locks = []
  state.sequence = []
  audited.length = 0
  seed({})
})

function uniqueViolation(constraint: string): Error {
  return Object.assign(new Error("duplicate key value violates unique constraint"), {
    code: "23505",
    constraint_name: constraint,
  })
}

describe("createIdpRule", () => {
  const input = { departmentId: FINANCE, idpGroupId: "finance", priority: 0, enabled: true }

  it("maps a second rule for the same group to 409 and keeps the database error as its cause", async () => {
    const violation = uniqueViolation("department_idp_rule_tenant_group_idx")
    state.ruleInsertError = violation
    await expect(createIdpRule(HOME_TENANT_ID, input)).rejects.toMatchObject({
      status: 409,
      code: "department_idp_rule_exists",
      cause: violation,
    })
  })

  it("passes any other unique violation through unchanged", async () => {
    const violation = uniqueViolation("department_idp_rule_pkey")
    state.ruleInsertError = violation
    await expect(createIdpRule(HOME_TENANT_ID, input, crypto.randomUUID())).rejects.toBe(violation)
  })

  it("refuses an archived department before writing", async () => {
    await expect(createIdpRule(HOME_TENANT_ID, { ...input, departmentId: ARCHIVED })).rejects.toMatchObject({
      status: 400,
      details: { issues: [{ path: "departmentId" }] },
    })
    expect(fake.writes).toEqual([])
  })
})

describe("reserved group names in department rules", () => {
  const LOOK_ALIKES = [
    ReservedGroups.LOCAL_ADMIN_GROUP,
    "LOCAL_ADMIN_GROUP",
    " local_admin_group ",
    "local_\u200badmin_group",
  ]

  it("refuses a rule for the reserved owner group in any spelling and writes nothing", async () => {
    for (const idpGroupId of LOOK_ALIKES) {
      await expect(
        createIdpRule(HOME_TENANT_ID, { departmentId: FINANCE, idpGroupId, priority: 0, enabled: true }),
      ).rejects.toMatchObject({ status: 400, details: { issues: [{ path: "idpGroupId" }] } })
    }
    expect(fake.writes).toEqual([])
  })

  it("rejects the reserved owner group in the rule schema", () => {
    for (const idpGroupId of LOOK_ALIKES) {
      expect(Department.IdpGroupId.safeParse(idpGroupId).success).toBe(false)
      expect(DepartmentIdpRules.Create.safeParse({ departmentId: FINANCE, idpGroupId }).success).toBe(false)
    }
    expect(Department.IdpGroupId.safeParse("finance").success).toBe(true)
  })

  it("never matches a stored rule for the reserved owner group", async () => {
    seed({ rules: [rule(ReservedGroups.LOCAL_ADMIN_GROUP, FINANCE, 0)] })
    expect(await resolveDepartmentFromIdpGroups(HOME_TENANT_ID, [ReservedGroups.LOCAL_ADMIN_GROUP])).toBeNull()
    expect(
      await applyIdpDepartmentRules({
        tenantId: HOME_TENANT_ID,
        userId: USER_ID,
        groupIds: [ReservedGroups.LOCAL_ADMIN_GROUP],
      }),
    ).toBe("no_rule")
    expect(membershipWrites()).toEqual([])
  })

  it("drops reserved names from the groups ensureUser hands to the rules", async () => {
    seed({ rules: [rule(ReservedGroups.LOCAL_ADMIN_GROUP, FINANCE, 0)] })
    state.inserted = true
    await ensureUser({
      tenantId: HOME_TENANT_ID,
      userId: IDP_SUBJECT,
      email: "person@corp.example",
      displayName: "Person",
      idpGroupIds: [ReservedGroups.LOCAL_ADMIN_GROUP],
    })
    expect(membershipWrites()).toEqual([])
    expect(state.licenceChecks).toBe(0)
  })
})

describe("resolveDepartmentFromIdpGroups", () => {
  it("picks the enabled matching rule with the lowest priority", async () => {
    seed({ rules: [rule("finance", FINANCE, 5), rule("sales", SALES, 1), rule("legal", LEGAL, 0, false)] })
    expect(await resolveDepartmentFromIdpGroups(HOME_TENANT_ID, ["finance", "sales", "legal"])).toBe(SALES)
  })

  it("breaks a priority tie by group ID, whatever order the rows arrive in", async () => {
    const tied = [rule("b-group", FINANCE, 1), rule("B-group", LEGAL, 1), rule("a-group", SALES, 1)]
    for (const rules of [tied, [...tied].reverse()]) {
      seed({ rules })
      expect(await resolveDepartmentFromIdpGroups(HOME_TENANT_ID, ["a-group", "b-group", "B-group"])).toBe(LEGAL)
    }
  })

  it("ignores a rule whose department is archived and falls through to the next one", async () => {
    seed({ rules: [rule("archived", ARCHIVED, 0), rule("finance", FINANCE, 9)] })
    expect(await resolveDepartmentFromIdpGroups(HOME_TENANT_ID, ["archived", "finance"])).toBe(FINANCE)
    expect(await resolveDepartmentFromIdpGroups(HOME_TENANT_ID, ["archived"])).toBeNull()
  })

  it("is inert without the identity provider licence, so stale rules assign nothing", async () => {
    seed({ rules: [rule("finance", FINANCE, 0)] })
    state.licensed = false
    state.failingTable = "department_idp_rule"
    expect(await resolveDepartmentFromIdpGroups(HOME_TENANT_ID, ["finance"])).toBeNull()
    expect(state.licenceChecks).toBe(1)
  })

  it("answers no department for a caller without groups, before checking the licence", async () => {
    seed({ rules: [rule("finance", FINANCE, 0)] })
    expect(await resolveDepartmentFromIdpGroups(HOME_TENANT_ID, [])).toBeNull()
    expect(state.licenceChecks).toBe(0)
  })
})

describe("assignIdpRuleDepartment", () => {
  it("writes nothing when the current primary department already is the rule's department", async () => {
    for (const source of ["idp_rule", "manual", "import"]) {
      seed({ memberships: [membership(FINANCE, source)] })
      expect(await assignIdpRuleDepartment({ tenantId: HOME_TENANT_ID, userId: USER_ID, departmentId: FINANCE })).toBe(
        "unchanged",
      )
    }
    expect(fake.writes).toEqual([])
  })

  it("keeps a primary department set by hand, by import or by SCIM", async () => {
    for (const source of ["manual", "import", "scim"]) {
      seed({ memberships: [membership(SALES, source)] })
      expect(await assignIdpRuleDepartment({ tenantId: HOME_TENANT_ID, userId: USER_ID, departmentId: FINANCE })).toBe(
        "kept",
      )
    }
    expect(fake.writes).toEqual([])
  })

  it("moves a department an earlier rule assigned, closing the old membership", async () => {
    seed({ memberships: [membership(SALES, "idp_rule")] })
    expect(await assignIdpRuleDepartment({ tenantId: HOME_TENANT_ID, userId: USER_ID, departmentId: FINANCE })).toBe(
      "assigned",
    )
    expect(membershipWrites().map((write) => write.op)).toEqual(["update", "insert"])
    expect(insertedMembership()).toMatchObject({ departmentId: FINANCE, source: "idp_rule", isPrimary: true })
  })

  it("assigns the rule's department to a person with no primary department", async () => {
    expect(await assignIdpRuleDepartment({ tenantId: HOME_TENANT_ID, userId: USER_ID, departmentId: FINANCE })).toBe(
      "assigned",
    )
    expect(membershipWrites().map((write) => write.op)).toEqual(["insert"])
  })

  it("reports a failure instead of throwing when the department was archived in the meantime", async () => {
    expect(await assignIdpRuleDepartment({ tenantId: HOME_TENANT_ID, userId: USER_ID, departmentId: ARCHIVED })).toBe(
      "failed",
    )
    expect(fake.writes).toEqual([])
    expect(warnings).toEqual(["identity provider department rule not applied"])
  })
})

describe("department assignment is serialised per person", () => {
  it("reads and writes a rule assignment in one transaction holding the person's row lock", async () => {
    seed({ memberships: [membership(SALES, "idp_rule")] })
    expect(await assignIdpRuleDepartment({ tenantId: HOME_TENANT_ID, userId: USER_ID, departmentId: FINANCE })).toBe(
      "assigned",
    )
    expect(state.transactions).toBe(1)
    expect(state.locks).toEqual(["user:no key update:transaction", "department:share:transaction"])
  })

  it("reads the clock for a rule assignment only after it holds the person's row lock", async () => {
    seed({ memberships: [membership(SALES, "idp_rule")] })
    await assignIdpRuleDepartment({ tenantId: HOME_TENANT_ID, userId: USER_ID, departmentId: FINANCE })
    expect(state.sequence).toEqual(["lock:user", "clock", "lock:department"])
    expect(insertedMembership()?.effectiveFrom).toBeInstanceOf(Date)
  })

  it("reads the clock for a revocation and a hand-set department only after the row lock", async () => {
    seed({ rules: [rule("finance", FINANCE, 0)], memberships: [membership(SALES, "idp_rule")] })
    await applyIdpDepartmentRules({
      tenantId: HOME_TENANT_ID,
      userId: USER_ID,
      groupIds: ["contractors"],
      revokeWithoutMatch: true,
    })
    expect(state.sequence).toEqual(["lock:user", "clock"])
    state.sequence = []
    await assignPrimaryDepartment({ tenantId: HOME_TENANT_ID, userId: USER_ID, departmentId: FINANCE })
    expect(state.sequence).toEqual(["lock:user", "lock:department", "clock"])
  })

  it("takes the same lock for a department set by hand", async () => {
    await assignPrimaryDepartment({ tenantId: HOME_TENANT_ID, userId: USER_ID, departmentId: FINANCE })
    expect(state.transactions).toBe(1)
    expect(state.locks).toEqual(["user:no key update:transaction", "department:share:transaction"])
    expect(insertedMembership()).toMatchObject({ departmentId: FINANCE, source: "manual" })
  })

  it("refuses a department archived after the rule was chosen, under the department's share lock", async () => {
    tables.department = tables.department.map((row) => (row.id === FINANCE ? { ...row, status: "archived" } : row))
    expect(await assignIdpRuleDepartment({ tenantId: HOME_TENANT_ID, userId: USER_ID, departmentId: FINANCE })).toBe(
      "failed",
    )
    await expect(
      assignPrimaryDepartment({ tenantId: HOME_TENANT_ID, userId: USER_ID, departmentId: FINANCE }),
    ).rejects.toMatchObject({ status: 400 })
    expect(state.locks.filter((lock) => lock.startsWith("department"))).toEqual([
      "department:share:transaction",
      "department:share:transaction",
    ])
    expect(membershipWrites()).toEqual([])
  })

  it("refuses an unknown person inside the transaction and writes nothing", async () => {
    tables.user = []
    await expect(
      assignPrimaryDepartment({ tenantId: HOME_TENANT_ID, userId: USER_ID, departmentId: FINANCE }),
    ).rejects.toMatchObject({ status: 404 })
    expect(membershipWrites()).toEqual([])
  })
})

describe("applyIdpDepartmentRules", () => {
  it("never throws when the rules cannot be read", async () => {
    state.failingTable = "department_idp_rule"
    expect(await applyIdpDepartmentRules({ tenantId: HOME_TENANT_ID, userId: USER_ID, groupIds: ["finance"] })).toBe(
      "failed",
    )
    expect(warnings).toEqual(["identity provider department rules not resolved"])
  })

  it("answers no_rule and writes nothing when only an archived department's rule matches", async () => {
    seed({ rules: [rule("archived", ARCHIVED, 0)] })
    expect(await applyIdpDepartmentRules({ tenantId: HOME_TENANT_ID, userId: USER_ID, groupIds: ["archived"] })).toBe(
      "no_rule",
    )
    expect(fake.writes).toEqual([])
  })
})

describe("ensureUser applies department rules only at sign-in and first provisioning", () => {
  const person = {
    tenantId: HOME_TENANT_ID,
    userId: IDP_SUBJECT,
    email: "person@corp.example",
    displayName: "Person",
    idpGroupIds: ["finance"],
  }

  beforeEach(() => {
    seed({ rules: [rule("finance", FINANCE, 0)], memberships: [membership(SALES, "idp_rule")] })
  })

  it("refreshes an existing person's profile with a separate update", async () => {
    await ensureUser(person)
    const userWrites = fake.writes.filter((write) => write.table === "user")
    expect(userWrites.map((write) => write.op)).toEqual(["update"])
    expect(userWrites[0]?.values).toMatchObject({
      email: "person@corp.example",
      displayName: "Person",
      entraObjectId: IDP_SUBJECT,
    })
  })

  it("leaves the rules to the caller when it defers them", async () => {
    const user = await ensureUser({ ...person, interactiveSignIn: true, deferDepartmentRules: true })
    expect(user).toEqual({ id: USER_ID, created: false })
    expect(membershipWrites()).toEqual([])
    await applyProvisioningDepartmentRules({ ...person, interactiveSignIn: true }, { id: USER_ID, created: false })
    expect(insertedMembership()).toMatchObject({ departmentId: FINANCE, source: "idp_rule" })
  })

  it("does not update a person the insert just created", async () => {
    state.inserted = true
    await ensureUser(person)
    expect(fake.writes.filter((write) => write.table === "user")).toEqual([])
  })

  it("leaves an existing person's department alone on an ordinary authenticated request", async () => {
    await ensureUser(person)
    expect(membershipWrites()).toEqual([])
    expect(state.licenceChecks).toBe(0)
  })

  it("applies the rules at an interactive sign-in", async () => {
    await ensureUser({ ...person, interactiveSignIn: true })
    expect(insertedMembership()).toMatchObject({ departmentId: FINANCE, source: "idp_rule" })
  })

  it("applies the rules when the person is provisioned for the first time", async () => {
    seed({ rules: [rule("finance", FINANCE, 0)] })
    state.inserted = true
    await ensureUser(person)
    expect(insertedMembership()).toMatchObject({ departmentId: FINANCE, source: "idp_rule" })
  })

  it("writes nothing at sign-in when the department is unchanged", async () => {
    seed({ rules: [rule("finance", FINANCE, 0)], memberships: [membership(FINANCE, "idp_rule")] })
    await ensureUser({ ...person, interactiveSignIn: true })
    expect(membershipWrites()).toEqual([])
  })

  it("keeps a department set by hand at sign-in", async () => {
    seed({ rules: [rule("finance", FINANCE, 0)], memberships: [membership(SALES, "manual")] })
    await ensureUser({ ...person, interactiveSignIn: true })
    expect(membershipWrites()).toEqual([])
  })

  it("signs in without error when the only matching rule points at an archived department", async () => {
    seed({ rules: [rule("stale", ARCHIVED, 0)] })
    state.inserted = true
    await expect(ensureUser({ ...person, idpGroupIds: ["stale"], interactiveSignIn: true })).resolves.toEqual({
      id: USER_ID,
      created: true,
    })
    expect(membershipWrites()).toEqual([])
  })

  it("signs in without error when the rules cannot be applied at all", async () => {
    state.failingTable = "user_department_membership"
    await expect(ensureUser({ ...person, interactiveSignIn: true })).resolves.toEqual({
      id: USER_ID,
      created: false,
    })
    expect(membershipWrites()).toEqual([])
  })

  it("assigns nothing at sign-in without the identity provider licence", async () => {
    state.licensed = false
    await ensureUser({ ...person, interactiveSignIn: true })
    expect(membershipWrites()).toEqual([])
  })
})

describe("an interactive sign-in that no rule matches any more", () => {
  const person = {
    tenantId: HOME_TENANT_ID,
    userId: IDP_SUBJECT,
    email: "person@corp.example",
    displayName: "Person",
    idpGroupIds: ["contractors"],
    interactiveSignIn: true,
    groupsClaimComplete: true,
  }

  function closedMembership(): Row | undefined {
    const write = membershipWrites().find((entry) => entry.op === "update")
    return write?.values as Row | undefined
  }

  it("closes the primary department an earlier rule assigned and audits it", async () => {
    seed({ rules: [rule("finance", FINANCE, 0)], memberships: [membership(SALES, "idp_rule")] })
    await ensureUser(person)
    expect(membershipWrites().map((write) => write.op)).toEqual(["update"])
    expect(closedMembership()).toHaveProperty("effectiveTo")
    expect(audited).toEqual([
      {
        action: "department_idp_rule_revoked",
        userId: USER_ID,
        details: { userId: USER_ID, departmentId: SALES, source: "idp_rule" },
      },
    ])
  })

  it("also closes it when the token carries an empty groups claim", async () => {
    seed({ rules: [rule("finance", FINANCE, 0)], memberships: [membership(SALES, "idp_rule")] })
    await ensureUser({ ...person, idpGroupIds: [] })
    expect(membershipWrites().map((write) => write.op)).toEqual(["update"])
  })

  it("keeps it when the token has no groups claim or the provider cut the claim short", async () => {
    seed({ rules: [rule("finance", FINANCE, 0)], memberships: [membership(SALES, "idp_rule")] })
    await ensureUser({ ...person, idpGroupIds: [], groupsClaimComplete: false })
    await ensureUser({ ...person, groupsClaimComplete: false })
    await ensureUser({ ...person, groupsClaimComplete: undefined })
    expect(membershipWrites()).toEqual([])
    expect(audited).toEqual([])
  })

  it("still assigns from the groups it knows when the claim was cut short", async () => {
    seed({ rules: [rule("finance", FINANCE, 0)], memberships: [membership(SALES, "idp_rule")] })
    await ensureUser({ ...person, idpGroupIds: ["finance"], groupsClaimComplete: false })
    expect(insertedMembership()).toMatchObject({ departmentId: FINANCE, source: "idp_rule" })
  })

  it("never touches a department set by hand, by import or by SCIM", async () => {
    for (const source of ["manual", "import", "scim"]) {
      seed({ rules: [rule("finance", FINANCE, 0)], memberships: [membership(SALES, source)] })
      await ensureUser(person)
    }
    expect(membershipWrites()).toEqual([])
    expect(audited).toEqual([])
  })

  it("keeps the rule's department without the identity provider licence", async () => {
    state.licensed = false
    seed({ rules: [rule("finance", FINANCE, 0)], memberships: [membership(SALES, "idp_rule")] })
    await ensureUser(person)
    expect(membershipWrites()).toEqual([])
  })

  it("keeps the rule's department on an ordinary authenticated request", async () => {
    seed({ rules: [rule("finance", FINANCE, 0)], memberships: [membership(SALES, "idp_rule")] })
    await ensureUser({ ...person, interactiveSignIn: false })
    expect(membershipWrites()).toEqual([])
    expect(state.licenceChecks).toBe(0)
  })
})

describe("department rule outcomes are audited", () => {
  it("audits an assignment", async () => {
    seed({ rules: [rule("finance", FINANCE, 0)] })
    expect(await applyIdpDepartmentRules({ tenantId: HOME_TENANT_ID, userId: USER_ID, groupIds: ["finance"] })).toBe(
      "assigned",
    )
    expect(audited).toEqual([
      {
        action: "department_idp_rule_assigned",
        userId: USER_ID,
        details: { userId: USER_ID, departmentId: FINANCE, source: "idp_rule" },
      },
    ])
  })

  it("audits a failure as well as logging it", async () => {
    state.failingTable = "department_idp_rule"
    expect(await applyIdpDepartmentRules({ tenantId: HOME_TENANT_ID, userId: USER_ID, groupIds: ["finance"] })).toBe(
      "failed",
    )
    expect(audited.map((entry) => entry.action)).toEqual(["department_idp_rule_failed"])
  })

  it("audits a failed write of the rule's department", async () => {
    seed({ rules: [rule("finance", FINANCE, 0)] })
    state.failingTable = "user_department_membership"
    expect(await applyIdpDepartmentRules({ tenantId: HOME_TENANT_ID, userId: USER_ID, groupIds: ["finance"] })).toBe(
      "failed",
    )
    expect(audited).toEqual([
      {
        action: "department_idp_rule_failed",
        userId: USER_ID,
        details: { userId: USER_ID, departmentId: FINANCE, source: "idp_rule" },
      },
    ])
  })

  it("audits a matching rule that left a hand-set, imported or SCIM department in place", async () => {
    for (const source of ["manual", "import", "scim"]) {
      seed({ rules: [rule("finance", FINANCE, 0)], memberships: [membership(SALES, source)] })
      expect(
        await applyIdpDepartmentRules({ tenantId: HOME_TENANT_ID, userId: USER_ID, groupIds: ["finance"] }),
      ).toBe("kept")
    }
    expect(audited).toEqual(
      Array.from({ length: 3 }, () => ({
        action: "department_idp_rule_kept",
        userId: USER_ID,
        details: { userId: USER_ID, departmentId: FINANCE, source: "idp_rule" },
      })),
    )
    expect(membershipWrites()).toEqual([])
  })

  it("audits nothing when nothing changes", async () => {
    seed({ rules: [rule("finance", FINANCE, 0)], memberships: [membership(FINANCE, "idp_rule")] })
    await applyIdpDepartmentRules({ tenantId: HOME_TENANT_ID, userId: USER_ID, groupIds: ["finance"] })
    await applyIdpDepartmentRules({ tenantId: HOME_TENANT_ID, userId: USER_ID, groupIds: ["nobody"] })
    expect(audited).toEqual([])
  })
})
