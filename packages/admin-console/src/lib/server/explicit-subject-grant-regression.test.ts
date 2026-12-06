import { afterAll, beforeEach, describe, expect, mock, test } from "bun:test"
import { Column, Param, StringChunk, getTableColumns, getTableName, is } from "drizzle-orm"

const TENANT = "11110000-0000-4000-8000-000000000001"
const FOREIGN_TENANT = "22220000-0000-4000-8000-000000000002"

const PRINCIPAL = "11110000-0000-4000-8000-0000000000a1"
const COLLEAGUE_PRINCIPAL = "11110000-0000-4000-8000-0000000000a2"
const DISABLED_PRINCIPAL = "11110000-0000-4000-8000-0000000000a3"
const FOREIGN_PRINCIPAL = "22220000-0000-4000-8000-0000000000a4"
const UNKNOWN_PRINCIPAL = "11110000-0000-4000-8000-0000000000ff"

const SUBJECT = "00u1a2b3c4d5e6f7g8h9"
const COLLEAGUE_SUBJECT = "auth0|65f1a2b3c4d5e6f7a8b9c0d1"
const FOREIGN_SUBJECT = "104857362910485736291"

const NAMED_INDIVIDUAL_ROLE = "11110000-0000-4000-8000-0000000000d1"
const GROUP_ROLE = "11110000-0000-4000-8000-0000000000d2"
const FOREIGN_ROLE = "22220000-0000-4000-8000-0000000000d3"

const OPS_GROUP = "ops-oncall"

type Row = Record<string, unknown>

interface Constraint {
  readonly column: unknown
  readonly values: readonly unknown[]
}

const fixtures = new Map<string, Row[]>()

function setRows(table: string, rows: Row[]): void {
  fixtures.set(table, rows)
}

function chunkText(node: unknown): string | null {
  return is(node, StringChunk) ? (node as unknown as { value: string[] }).value.join("") : null
}

function flattenChunks(node: unknown, out: unknown[]): void {
  const candidate = node as { queryChunks?: unknown[] } | null
  if (candidate && typeof candidate === "object" && Array.isArray(candidate.queryChunks)) {
    for (const chunk of candidate.queryChunks) flattenChunks(chunk, out)
    return
  }
  out.push(node)
}

function constraintsOf(condition: unknown): Constraint[] {
  if (condition === undefined || condition === null) return []
  const flat: unknown[] = []
  flattenChunks(condition, flat)
  for (const node of flat) {
    if (chunkText(node)?.includes(" or ")) {
      throw new Error("role resolution must never disjoin key spaces")
    }
  }

  const found: Constraint[] = []
  for (let index = 0; index < flat.length; index += 1) {
    const column = flat[index]
    if (!is(column, Column)) continue
    const operator = chunkText(flat[index + 1])
    if (operator === " = ") {
      const param = flat[index + 2]
      if (is(param, Param)) found.push({ column, values: [(param as unknown as { value: unknown }).value] })
      continue
    }
    if (operator === " in ") {
      const values: unknown[] = []
      for (let scan = index + 2; scan < flat.length; scan += 1) {
        const node = flat[scan]
        if (is(node, Column)) break
        if (Array.isArray(node)) {
          for (const entry of node) values.push(is(entry, Param) ? (entry as { value: unknown }).value : entry)
          continue
        }
        if (!is(node, Param)) continue
        const value = (node as unknown as { value: unknown }).value
        if (Array.isArray(value)) values.push(...value)
        else values.push(value)
      }
      found.push({ column, values })
    }
  }
  return found
}

function rowMatches(row: Row, table: unknown, constraints: readonly Constraint[]): boolean {
  const columns = Object.entries(getTableColumns(table as never)) as Array<[string, unknown]>
  for (const constraint of constraints) {
    const entry = columns.find(([, column]) => column === constraint.column)
    if (!entry) continue
    if (!constraint.values.includes(row[entry[0]])) return false
  }
  return true
}

function makeDb() {
  return {
    select(projection?: Record<string, unknown>) {
      let table: unknown
      let tableName = ""
      let constraints: readonly Constraint[] = []
      let cap = Number.POSITIVE_INFINITY
      const builder: Record<string, unknown> = {
        from(source: unknown) {
          table = source
          tableName = getTableName(source as never)
          return builder
        },
        where(condition: unknown) {
          constraints = constraintsOf(condition)
          return builder
        },
        limit(value: number) {
          cap = value
          return builder
        },
        orderBy: () => builder,
        then(resolve: (rows: Row[]) => unknown) {
          const rows = (fixtures.get(tableName) ?? [])
            .filter((row) => rowMatches(row, table, constraints))
            .slice(0, cap)
            .map((row) => {
              if (!projection) return { ...row }
              const picked: Row = {}
              for (const key of Object.keys(projection)) picked[key] = row[key]
              return picked
            })
          return Promise.resolve(resolve(rows))
        },
      }
      return builder
    },
  }
}

mock.module("#db", () => ({ db: () => makeDb() }))

const { resolveEffectiveRoleIds } = await import("./gateway-roles")
const { resolveMatchedRoleIdsForSubject } = await import("./subject-role-resolution")

function user(id: string, overrides: Row = {}): Row {
  return {
    id,
    tenantId: TENANT,
    idpUserId: SUBJECT,
    entraObjectId: SUBJECT,
    email: `${id}@ellmgate.invalid`,
    displayName: "A Person",
    enabled: true,
    ...overrides,
  }
}

function role(id: string, overrides: Row = {}): Row {
  return {
    id,
    tenantId: TENANT,
    name: `role-${id.slice(-2)}`,
    idpGroupIds: [],
    entraGroupIds: [],
    applicability: "explicit_subjects",
    permissions: { view_operational_logs: true },
    isSystem: false,
    ...overrides,
  }
}

function grant(roleId: string, subjectId: string, overrides: Row = {}): Row {
  return {
    id: `${roleId}:${subjectId}`,
    tenantId: TENANT,
    roleId,
    subjectId,
    status: "active",
    source: "tenant_provisioning",
    assignedBy: "tenant_provisioning",
    reason: "first administrator assigned during tenant provisioning",
    revokedAt: null,
    ...overrides,
  }
}

beforeEach(() => {
  fixtures.clear()
  setRows("user", [
    user(PRINCIPAL),
    user(COLLEAGUE_PRINCIPAL, { idpUserId: COLLEAGUE_SUBJECT, entraObjectId: COLLEAGUE_SUBJECT }),
    user(DISABLED_PRINCIPAL, { idpUserId: "okta|disabled", entraObjectId: "okta|disabled", enabled: false }),
    user(FOREIGN_PRINCIPAL, {
      tenantId: FOREIGN_TENANT,
      idpUserId: FOREIGN_SUBJECT,
      entraObjectId: FOREIGN_SUBJECT,
    }),
  ])
  setRows("role", [
    role(NAMED_INDIVIDUAL_ROLE),
    role(GROUP_ROLE, {
      applicability: "explicit_groups",
      idpGroupIds: [OPS_GROUP],
      permissions: { use_agent: true },
    }),
    role(FOREIGN_ROLE, { tenantId: FOREIGN_TENANT }),
  ])
  setRows("role_subject_assignment", [
    grant(NAMED_INDIVIDUAL_ROLE, SUBJECT),
    grant(FOREIGN_ROLE, FOREIGN_SUBJECT, { tenantId: FOREIGN_TENANT }),
  ])
})

describe("an explicit-subject grant applies gateway-side", () => {
  test("the named individual's role resolves from the principal the gateway sends", async () => {
    const roleIds = await resolveEffectiveRoleIds(TENANT, [], [], PRINCIPAL)

    expect(roleIds).toContain(NAMED_INDIVIDUAL_ROLE)
  })

  test("a grant written before this change resolves without being rewritten", async () => {
    const before = (fixtures.get("role_subject_assignment") ?? []).map((row) => ({ ...row }))

    const roleIds = await resolveEffectiveRoleIds(TENANT, [], [], PRINCIPAL)

    expect(roleIds).toContain(NAMED_INDIVIDUAL_ROLE)
    expect(fixtures.get("role_subject_assignment")).toEqual(before)
    expect(before[0]!.subjectId).toBe(SUBJECT)
  })

  test("the grant resolves through every gateway consumer's shared entry point", async () => {
    const withGroups = await resolveEffectiveRoleIds(TENANT, [OPS_GROUP], [], PRINCIPAL)

    expect(withGroups).toContain(NAMED_INDIVIDUAL_ROLE)
    expect(withGroups).toContain(GROUP_ROLE)
  })
})

describe("group-derived roles are untouched", () => {
  test("a group role resolves for a principal with no explicit grant", async () => {
    const roleIds = await resolveEffectiveRoleIds(TENANT, [OPS_GROUP], [], COLLEAGUE_PRINCIPAL)

    expect(roleIds).toEqual([GROUP_ROLE])
  })

  test("a group role still resolves when the principal cannot be resolved at all", async () => {
    const roleIds = await resolveEffectiveRoleIds(TENANT, [OPS_GROUP], [], UNKNOWN_PRINCIPAL)

    expect(roleIds).toEqual([GROUP_ROLE])
  })

  test("a group role resolves when no principal is presented", async () => {
    expect(await resolveEffectiveRoleIds(TENANT, [OPS_GROUP], [], null)).toEqual([GROUP_ROLE])
  })
})

describe("the console keeps looking up by IdP subject", () => {
  test("the console path matches the named individual on the subject it has always used", async () => {
    const roleIds = await resolveMatchedRoleIdsForSubject({ tenantId: TENANT, subjectId: SUBJECT, groups: [] })

    expect(roleIds).toEqual([NAMED_INDIVIDUAL_ROLE])
  })

  test("the console path never matches an explicit grant on a principal", async () => {
    const roleIds = await resolveMatchedRoleIdsForSubject({ tenantId: TENANT, subjectId: PRINCIPAL, groups: [] })

    expect(roleIds).toEqual([])
  })
})

describe("failing closed", () => {
  test("an unresolvable principal grants no explicit-subject role", async () => {
    expect(await resolveEffectiveRoleIds(TENANT, [], [], UNKNOWN_PRINCIPAL)).toEqual([])
  })

  test("a disabled user grants no explicit-subject role", async () => {
    setRows("role_subject_assignment", [grant(NAMED_INDIVIDUAL_ROLE, "okta|disabled")])

    expect(await resolveEffectiveRoleIds(TENANT, [], [], DISABLED_PRINCIPAL)).toEqual([])
  })

  test("a principal that is not a UUID grants nothing", async () => {
    for (const candidate of [SUBJECT, "auth0|abc", "local:owner@ellmgate.invalid", "", "   "]) {
      expect(await resolveEffectiveRoleIds(TENANT, [], [], candidate)).toEqual([])
    }
  })
})

describe("two identities never collapse onto one grant", () => {
  test("a colleague's principal does not pick up the named individual's grant", async () => {
    expect(await resolveEffectiveRoleIds(TENANT, [], [], COLLEAGUE_PRINCIPAL)).toEqual([])
  })

  test("a grant recorded against a colleague's primary key is never matched by that colleague", async () => {
    setRows("role_subject_assignment", [grant(NAMED_INDIVIDUAL_ROLE, COLLEAGUE_PRINCIPAL)])

    expect(await resolveEffectiveRoleIds(TENANT, [], [], COLLEAGUE_PRINCIPAL)).toEqual([])
    expect(await resolveEffectiveRoleIds(TENANT, [], [], PRINCIPAL)).toEqual([])
  })

  test("each principal resolves to exactly its own grant", async () => {
    setRows("role_subject_assignment", [grant(NAMED_INDIVIDUAL_ROLE, SUBJECT), grant(GROUP_ROLE, COLLEAGUE_SUBJECT)])
    setRows("role", [role(NAMED_INDIVIDUAL_ROLE), role(GROUP_ROLE)])

    expect(await resolveEffectiveRoleIds(TENANT, [], [], PRINCIPAL)).toEqual([NAMED_INDIVIDUAL_ROLE])
    expect(await resolveEffectiveRoleIds(TENANT, [], [], COLLEAGUE_PRINCIPAL)).toEqual([GROUP_ROLE])
  })
})

describe("foreign-tenant negative controls", () => {
  test("a principal from another tenant grants nothing here", async () => {
    expect(await resolveEffectiveRoleIds(TENANT, [], [], FOREIGN_PRINCIPAL)).toEqual([])
  })

  test("a foreign-tenant grant on the same subject never applies in this tenant", async () => {
    setRows("role_subject_assignment", [
      grant(NAMED_INDIVIDUAL_ROLE, SUBJECT, { tenantId: FOREIGN_TENANT, id: "foreign-grant" }),
    ])

    expect(await resolveEffectiveRoleIds(TENANT, [], [], PRINCIPAL)).toEqual([])
  })

  test("the home principal grants nothing when evaluated under a foreign tenant", async () => {
    expect(await resolveEffectiveRoleIds(FOREIGN_TENANT, [], [], PRINCIPAL)).toEqual([])
  })
})

afterAll(() => {
  mock.restore()
})
