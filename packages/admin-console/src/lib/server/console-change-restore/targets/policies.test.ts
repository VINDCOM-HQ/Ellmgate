import { beforeEach, describe, expect, it, mock } from "bun:test"
import { ApiError } from "@vindcom/platform-core/http/api-error"
import * as actualDb from "#db"
import * as actualAuth from "#lib/server/auth.ts"
import * as actualPriority from "#lib/server/policy-priority.ts"
import { useUnlimitedEdition } from "#lib/server/edition-limit.test-support.ts"

useUnlimitedEdition()

const limitCalls: string[] = []
let atLimit = false
mock.module("#lib/server/edition-limit-guard.ts", () => ({
  EditionLimitGuard: {
    assertCanAdd: async (_tx: unknown, _tenantId: string, resource: "policies", _names: readonly string[]) => {
      limitCalls.push(resource)
      if (atLimit) throw new ApiError(403, "Community Edition allows up to 5 policies.", "license_required")
    },
    importRefusal: async () => null,
  },
}))

const TENANT = "a1000000-0000-4000-8000-000000000001"
const POLICY = "b1000000-0000-4000-8000-000000000001"
const OTHER = "b1000000-0000-4000-8000-000000000002"
const KEPT_RULE = "r-kept"
const TAKEN_RULE = "r-taken"

type Row = Record<string, unknown>

const state = {
  rows: [] as Row[],
  updates: [] as Row[],
  inserts: [] as Row[],
  idFree: true,
  denied: false,
  reorders: [] as string[][],
}

function query(result: readonly Row[]): Promise<readonly Row[]> & Record<string, () => unknown> {
  return Object.assign(Promise.resolve(result), {
    where: () => query(result),
    limit: () => query(result),
    for: () => query(result),
  })
}

const fakeDb = {
  select: () => ({ from: () => ({ where: () => query(state.rows) }) }),
  update: () => ({
    set: (values: Row) => ({
      where: () => ({
        returning: async () => {
          state.updates.push(values)
          return [{ ...state.rows[0], ...values }]
        },
      }),
    }),
  }),
  insert: () => ({
    values: (values: Row) => ({
      onConflictDoNothing: () => ({
        returning: async () => {
          state.inserts.push(values)
          return state.idFree ? [{ ...values }] : []
        },
      }),
    }),
  }),
}

const fakeDbWithTransactions = { ...fakeDb, transaction: async <T>(run: (tx: typeof fakeDb) => Promise<T>) => run(fakeDb) }

mock.module("#db", () => ({ ...actualDb, db: () => fakeDbWithTransactions }))

mock.module("#lib/server/auth.ts", () => ({
  ...actualAuth,
  requireRole: async (_request: Request, permission: string) => {
    if (state.denied) throw new ApiError(403, `missing ${permission}`, "forbidden")
    return { tenantId: TENANT, userId: "u", email: "admin@example.test", roles: [], session: null }
  },
}))

mock.module("#lib/server/policy-priority.ts", () => ({
  ...actualPriority,
  reorderPolicies: async (_tenantId: string, order: readonly string[]) => {
    state.reorders.push([...order])
    return { before: [...order].reverse(), after: [...order], moved: [{ id: order[0], from: 1, to: 2 }] }
  },
}))

const { claimableRuleIds, policyRestoreTargets, securityUpdateOf } = await import("./policies")

const policies = policyRestoreTargets.find((target) => target.resource === "policies")!
const blockSettings = policyRestoreTargets.find((target) => target.resource === "policy_block_settings")!
const security = policyRestoreTargets.find((target) => target.resource === "security_config")!

const ACTOR = { tenantId: TENANT, userId: "u", email: "admin@example.test", roles: [], session: null }

function policyRow(overrides: Row = {}): Row {
  return {
    id: POLICY,
    tenantId: TENANT,
    name: "Shell",
    type: "tool_permission",
    rules: [{ ruleId: KEPT_RULE, permission: "bash", pattern: "rm *", action: "deny" }],
    controls: [],
    onBlock: "inherit",
    roleIds: [],
    userIds: [],
    priority: 5,
    enabled: true,
    ...overrides,
  }
}

function otherPolicy(overrides: Row = {}): Row {
  return {
    id: OTHER,
    name: "Other",
    type: "tool_permission",
    rules: [{ ruleId: TAKEN_RULE, permission: "read", pattern: "*", action: "allow" }],
    priority: 9,
    ...overrides,
  }
}

function recordedPolicy(): Row {
  return Object.fromEntries(Object.entries(policyRow()).filter(([key]) => key !== "id" && key !== "tenantId"))
}

function input(values: Row, current: Row | null, resourceKey = POLICY) {
  return { actor: ACTOR, request: new Request("http://localhost/"), resourceKey, values, current }
}

async function refusal(promise: Promise<unknown>): Promise<{ status: number; code: string | undefined }> {
  try {
    await promise
    return { status: 0, code: undefined }
  } catch (error) {
    const failure = error as { status?: number; code?: string }
    return { status: failure.status ?? -1, code: failure.code }
  }
}

beforeEach(() => {
  Object.assign(state, { rows: [policyRow(), otherPolicy()], updates: [], inserts: [], idFree: true, denied: false, reorders: [] })
})

describe("policy restore rule ids", () => {
  it("keeps an id no other policy holds and strips taken or repeated ids", () => {
    const rules = [
      { ruleId: KEPT_RULE, permission: "bash", action: "deny" },
      { ruleId: TAKEN_RULE, permission: "read", action: "allow" },
      { ruleId: KEPT_RULE, permission: "write", action: "ask" },
    ]
    expect(claimableRuleIds(rules, new Set([TAKEN_RULE]))).toEqual([
      { ruleId: KEPT_RULE, permission: "bash", action: "deny" },
      { permission: "read", action: "allow" },
      { permission: "write", action: "ask" },
    ])
  })
})

describe("policies restore target", () => {
  it("restores the recorded rules, keeping the old rule id and giving a taken one a fresh id", async () => {
    const values = {
      name: "Shell (restored)",
      type: "tool_permission",
      rules: [
        { ruleId: KEPT_RULE, permission: "bash", pattern: "rm *", action: "deny" },
        { ruleId: TAKEN_RULE, permission: "curl", pattern: "*", action: "ask" },
      ],
      controls: [],
      onBlock: "inherit",
      roleIds: [],
      userIds: [],
      priority: 5,
      enabled: false,
    }
    const applied = await policies.apply(input(values, policyRow()))
    const written = state.updates[0]!
    const rules = written.rules as Row[]
    expect(written.name).toBe("Shell (restored)")
    expect(written.enabled).toBe(false)
    expect(rules[0]!.ruleId).toBe(KEPT_RULE)
    expect(rules[1]!.ruleId).not.toBe(TAKEN_RULE)
    expect(typeof rules[1]!.ruleId).toBe("string")
    expect(applied.details).toMatchObject({ ruleIds: { removed: [] } })
  })

  it("refuses recorded values the current schema rejects as restore_invalid", async () => {
    const bad = { rules: [{ permission: "bash", pattern: "*", action: "explode" }] }
    expect(await refusal(policies.apply(input(bad, policyRow())))).toEqual({ status: 409, code: "restore_invalid" })
    expect(state.updates).toEqual([])
  })

  it("turns a failed route check into restore_invalid", async () => {
    const stale = { roleIds: ["c1000000-0000-4000-8000-0000000000aa"] }
    expect(await refusal(policies.apply(input(stale, policyRow())))).toEqual({ status: 409, code: "restore_invalid" })
    expect(state.updates).toEqual([])
  })

  it("keeps the priority check of the edit route", async () => {
    const clash = { priority: 9 }
    expect(await refusal(policies.apply(input(clash, policyRow())))).toEqual({
      status: 409,
      code: "policy_priority_taken",
    })
  })

  it("recreates a deleted policy under its old id", async () => {
    state.rows = [otherPolicy()]
    const recorded = recordedPolicy()
    const applied = await policies.apply(input(recorded, null))
    expect(state.inserts[0]).toMatchObject({ id: POLICY, tenantId: TENANT, name: "Shell", priority: 5 })
    expect(applied.before).toBeNull()
  })

  it("refuses to recreate a policy past the Community policy limit", async () => {
    state.rows = [otherPolicy()]
    atLimit = true
    expect(await refusal(policies.apply(input(recordedPolicy(), null)))).toEqual({
      status: 403,
      code: "license_required",
    })
    atLimit = false
    expect(state.inserts).toEqual([])
    expect(limitCalls).toContain("policies")
  })

  it("refuses to recreate when the priority is taken or the id is in use", async () => {
    state.rows = [otherPolicy({ priority: 5 })]
    const recorded = recordedPolicy()
    expect(await refusal(policies.apply(input(recorded, null)))).toEqual({ status: 409, code: "policy_priority_taken" })
    state.rows = [otherPolicy()]
    state.idFree = false
    expect(await refusal(policies.apply(input(recorded, null)))).toEqual({ status: 409, code: "restore_unsupported" })
  })

  it("restores the precedence order through the reorder function", async () => {
    const order = [POLICY, OTHER]
    const applied = await policies.apply(input({ order }, { order: [OTHER, POLICY] }, "order"))
    expect(state.reorders).toEqual([order])
    expect(applied.after).toEqual({ order })
    expect(await refusal(policies.apply(input({ order: [POLICY, POLICY] }, null, "order")))).toEqual({
      status: 409,
      code: "restore_invalid",
    })
  })

  it("refuses a key that names no policy", async () => {
    expect(await refusal(policies.current(TENANT, "not-a-policy"))).toEqual({ status: 409, code: "restore_unsupported" })
  })

  it("needs manage_security like the edit route", async () => {
    state.denied = true
    expect(await refusal(policies.authorize(new Request("http://localhost/"), POLICY))).toEqual({
      status: 403,
      code: "forbidden",
    })
    expect(await refusal(blockSettings.authorize(new Request("http://localhost/"), TENANT))).toEqual({
      status: 403,
      code: "forbidden",
    })
    expect(await refusal(security.authorize(new Request("http://localhost/"), ""))).toEqual({
      status: 403,
      code: "forbidden",
    })
  })

  it("declares the restorable fields and recreate support", () => {
    expect(policies.recreate).toBe(true)
    expect(policies.fields).toEqual(
      expect.arrayContaining(["rules", "controls", "onBlock", "roleIds", "userIds", "enabled", "priority", "order"]),
    )
    expect(security.secretFields).toEqual(["siemExportWebhookUrl"])
    expect(security.fields).not.toContain("siemExportWebhookUrl")
  })
})

describe("policy block settings restore target", () => {
  it("refuses values the current schema rejects", async () => {
    const bad = { default: "explode" }
    expect(await refusal(blockSettings.apply(input(bad, null, TENANT)))).toEqual({ status: 409, code: "restore_invalid" })
  })
})

describe("security configuration restore values", () => {
  it("maps the recorded audit shape back to an update and keeps terms, domains and the webhook", () => {
    const update = securityUpdateOf({
      enabled: true,
      canaryTokensEnabled: true,
      canaryTokensAction: "alert",
      termMasking: { enabled: true, termCount: 3 },
      shadowAiDiscovery: { enabled: true, scanIntervalMinutes: 60, workEmailDomains: null, sdkPackagePaths: [] },
      siemExportIntervalMinutes: 30,
    })
    expect(update).toEqual({
      enabled: true,
      canaryTokens: { enabled: true, action: "alert" },
      termMasking: { enabled: true },
      shadowAiDiscovery: { enabled: true, scanIntervalMinutes: 60, sdkPackagePaths: [] },
      siemExportIntervalMinutes: 30,
    })
    expect(update).not.toHaveProperty("siemExportWebhookUrl")
  })

  it("refuses values the current schema rejects", () => {
    expect(() => securityUpdateOf({ siemExportIntervalMinutes: 5 })).toThrow(ApiError)
  })
})
