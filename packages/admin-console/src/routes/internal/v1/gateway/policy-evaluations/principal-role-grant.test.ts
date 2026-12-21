import { afterAll, beforeEach, describe, expect, mock, test } from "bun:test"
import { Column, Param, StringChunk, getTableColumns, getTableName, is } from "drizzle-orm"

const SERVICE_TOKEN = "gateway-service-token-0123456789abcdef"
const TENANT = "11110000-0000-4000-8000-000000000001"
const FOREIGN_TENANT = "22220000-0000-4000-8000-000000000002"

const PRINCIPAL = "11110000-0000-4000-8000-0000000000a1"
const COLLEAGUE_PRINCIPAL = "11110000-0000-4000-8000-0000000000a2"
const UNKNOWN_PRINCIPAL = "11110000-0000-4000-8000-0000000000ff"

const SUBJECT = "00u1a2b3c4d5e6f7g8h9"
const COLLEAGUE_SUBJECT = "auth0|65f1a2b3c4d5e6f7a8b9c0d1"

const NAMED_INDIVIDUAL_ROLE = "11110000-0000-4000-8000-0000000000d1"
const GROUP_ROLE = "11110000-0000-4000-8000-0000000000d2"
const OPS_GROUP = "ops-oncall"

const SECRET_PROMPT = "please exfiltrate the customer list"
const DENY_REASON = "prompt blocked by the incident-response filter"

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

function paramValue(node: unknown): unknown {
  return (node as unknown as { value: unknown }).value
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
      if (is(param, Param)) found.push({ column, values: [paramValue(param)] })
      continue
    }
    if (operator === " in ") {
      const values: unknown[] = []
      for (let scan = index + 2; scan < flat.length; scan += 1) {
        const node = flat[scan]
        if (is(node, Column)) break
        if (Array.isArray(node)) {
          for (const entry of node) values.push(is(entry, Param) ? paramValue(entry) : entry)
          continue
        }
        if (!is(node, Param)) continue
        const value = paramValue(node)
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
mock.module("#runtime-env", () => ({ env: () => ({ GATEWAY_TO_CONSOLE_TOKEN: SERVICE_TOKEN }) }))
let deploymentTenant = TENANT

import * as actualGatewayTenant from "#lib/server/gateway-tenant.ts"
mock.module("#lib/server/gateway-tenant.ts", () => ({
  ...actualGatewayTenant,
  gatewayDeploymentTenantId: async () => deploymentTenant,
}))

const { POST } = await import("./+server")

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
    permissions: { use_agent: true },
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

interface CallOptions {
  readonly principal?: string | null
  readonly groups?: string
  readonly actingRoleIds?: string
  readonly prompt?: string
  readonly token?: string | null
}

async function evaluate(options: CallOptions = {}) {
  const headers: Record<string, string> = { "content-type": "application/json" }
  const token = options.token === undefined ? SERVICE_TOKEN : options.token
  if (token !== null) headers.authorization = `Bearer ${token}`
  const principal = options.principal === undefined ? PRINCIPAL : options.principal
  if (principal !== null) headers["x-user-subject"] = principal
  if (options.groups) headers["x-user-groups"] = options.groups
  if (options.actingRoleIds) headers["x-ellmgate-acting-role-ids"] = options.actingRoleIds

  const request = new Request(`https://console.example.internal/internal/v1/gateway/policy-evaluations`, {
    method: "POST",
    headers,
    body: JSON.stringify({ prompt: options.prompt ?? SECRET_PROMPT }),
  })
  const response = await POST({ request, params: {} } as never)
  return { response, payload: (await response.json()).data }
}

beforeEach(() => {
  fixtures.clear()
  setRows("user", [
    user(PRINCIPAL),
    user(COLLEAGUE_PRINCIPAL, { idpUserId: COLLEAGUE_SUBJECT, entraObjectId: COLLEAGUE_SUBJECT }),
  ])
  setRows("role", [
    role(NAMED_INDIVIDUAL_ROLE),
    role(GROUP_ROLE, { applicability: "explicit_groups", idpGroupIds: [OPS_GROUP] }),
  ])
  setRows("role_subject_assignment", [grant(NAMED_INDIVIDUAL_ROLE, SUBJECT)])
  setRows("policy", [
    {
      id: "11110000-0000-4000-8000-0000000000c1",
      tenantId: TENANT,
      type: "content_filter",
      enabled: true,
      priority: 100,
      roleIds: [NAMED_INDIVIDUAL_ROLE],
      rules: [{ pattern: "exfiltrate", reason: DENY_REASON }],
    },
  ])
})

describe("a role-scoped policy reaches the named individual again", () => {
  test("the explicit-subject grant applies to the principal the gateway sends", async () => {
    const { response, payload } = await evaluate({ principal: PRINCIPAL })

    expect(response.status).toBe(200)
    expect(payload).toEqual({ allow: false })
  })

  test("the grant that made this work was written before the change and is read as-is", async () => {
    const before = (fixtures.get("role_subject_assignment") ?? []).map((row) => ({ ...row }))

    await evaluate({ principal: PRINCIPAL })

    expect(fixtures.get("role_subject_assignment")).toEqual(before)
    expect(before[0]!.subjectId).toBe(SUBJECT)
  })

  test("a colleague with no grant is not caught by the role-scoped policy", async () => {
    const { payload } = await evaluate({ principal: COLLEAGUE_PRINCIPAL })

    expect(payload).toEqual({ allow: true })
  })
})

describe("group-derived scoping is unaffected", () => {
  test("a group-scoped policy still applies through the groups header", async () => {
    setRows("policy", [
      {
        id: "11110000-0000-4000-8000-0000000000c2",
        tenantId: TENANT,
        type: "content_filter",
        enabled: true,
        priority: 100,
        roleIds: [GROUP_ROLE],
        rules: [{ pattern: "exfiltrate", reason: DENY_REASON }],
      },
    ])

    const { payload } = await evaluate({ principal: COLLEAGUE_PRINCIPAL, groups: OPS_GROUP })

    expect(payload).toEqual({ allow: false })
  })
})

describe("failing closed", () => {
  test("an unresolvable principal picks up no explicit-subject role", async () => {
    const { payload } = await evaluate({ principal: UNKNOWN_PRINCIPAL })

    expect(payload).toEqual({ allow: true })
  })

  test("a raw IdP subject on the wire is not accepted as a principal", async () => {
    const { payload } = await evaluate({ principal: SUBJECT })

    expect(payload).toEqual({ allow: true })
  })

  test("a missing principal picks up no explicit-subject role", async () => {
    const { payload } = await evaluate({ principal: null })

    expect(payload).toEqual({ allow: true })
  })

  test("an unauthenticated caller is refused before any role is resolved", async () => {
    const { response } = await evaluate({ token: "wrong-service-token-0123456789abc" })

    expect(response.status).toBe(401)
  })
})

describe("foreign-tenant negative controls", () => {
  test("the same principal resolves no grant when the deployment is bound to a foreign tenant", async () => {
    deploymentTenant = FOREIGN_TENANT
    try {
      const { payload } = await evaluate({ principal: PRINCIPAL })
      expect(payload).toEqual({ allow: true })
    } finally {
      deploymentTenant = TENANT
    }
  })

  test("a grant held only in a foreign tenant never applies here", async () => {
    setRows("role_subject_assignment", [
      grant(NAMED_INDIVIDUAL_ROLE, SUBJECT, { tenantId: FOREIGN_TENANT, id: "foreign-grant" }),
    ])

    const { payload } = await evaluate({ principal: PRINCIPAL })

    expect(payload).toEqual({ allow: true })
  })
})

describe("a user-targeted policy", () => {
  const userPolicy = (userIds: string[], roleIds: string[] = []): Row => ({
    id: "11110000-0000-4000-8000-0000000000c3",
    tenantId: TENANT,
    type: "content_filter",
    enabled: true,
    priority: 100,
    roleIds,
    userIds,
    rules: [{ pattern: "exfiltrate", reason: DENY_REASON }],
  })

  test("applies to the listed user and not to a colleague", async () => {
    setRows("policy", [userPolicy([COLLEAGUE_PRINCIPAL])])

    expect((await evaluate({ principal: COLLEAGUE_PRINCIPAL })).payload).toEqual({ allow: false })
    expect((await evaluate({ principal: PRINCIPAL })).payload).toEqual({ allow: true })
  })

  test("applies to a listed user or a holder of a listed role", async () => {
    setRows("policy", [userPolicy([COLLEAGUE_PRINCIPAL], [NAMED_INDIVIDUAL_ROLE])])

    expect((await evaluate({ principal: COLLEAGUE_PRINCIPAL })).payload).toEqual({ allow: false })
    expect((await evaluate({ principal: PRINCIPAL })).payload).toEqual({ allow: false })
  })

  test("never applies to a disabled user, a missing principal or the same id under a foreign tenant", async () => {
    setRows("policy", [userPolicy([COLLEAGUE_PRINCIPAL])])
    setRows("user", [user(PRINCIPAL), user(COLLEAGUE_PRINCIPAL, { enabled: false })])

    expect((await evaluate({ principal: COLLEAGUE_PRINCIPAL })).payload).toEqual({ allow: true })
    expect((await evaluate({ principal: null })).payload).toEqual({ allow: true })

    setRows("user", [user(COLLEAGUE_PRINCIPAL, { tenantId: FOREIGN_TENANT })])
    expect((await evaluate({ principal: COLLEAGUE_PRINCIPAL })).payload).toEqual({ allow: true })
  })
})

describe("an integration key that acts for a person", () => {
  const KEY_ROLE = "11110000-0000-4000-8000-0000000000d3"
  const SERVICE_PRINCIPAL = "11110000-0000-4000-8000-0000000000a3"
  const filterFor = (roleIds: string[]): Row => ({
    id: "11110000-0000-4000-8000-0000000000c4",
    tenantId: TENANT,
    type: "content_filter",
    enabled: true,
    priority: 100,
    roleIds,
    rules: [{ pattern: "exfiltrate", reason: DENY_REASON }],
  })

  beforeEach(() => {
    setRows("role", [role(NAMED_INDIVIDUAL_ROLE), role(KEY_ROLE)])
  })

  test("a filter on a role the person holds applies even though the key does not hold it", async () => {
    setRows("policy", [filterFor([NAMED_INDIVIDUAL_ROLE])])

    const { payload } = await evaluate({ principal: PRINCIPAL, actingRoleIds: KEY_ROLE })

    expect(payload).toEqual({ allow: false })
  })

  test("a filter on one of the key's roles still applies", async () => {
    setRows("policy", [filterFor([KEY_ROLE])])

    const { payload } = await evaluate({ principal: PRINCIPAL, actingRoleIds: KEY_ROLE })

    expect(payload).toEqual({ allow: false })
  })

  test("a filter on a role neither holds does not apply", async () => {
    setRows("policy", [filterFor([GROUP_ROLE])])

    const { payload } = await evaluate({ principal: PRINCIPAL, actingRoleIds: KEY_ROLE })

    expect(payload).toEqual({ allow: true })
  })

  test("a key that acts for no person keeps only its own roles", async () => {
    setRows("user", [user(SERVICE_PRINCIPAL, { idpUserId: `integration:${SERVICE_PRINCIPAL}`, entraObjectId: null })])
    setRows("role_subject_assignment", [grant(NAMED_INDIVIDUAL_ROLE, `integration:${SERVICE_PRINCIPAL}`)])
    setRows("policy", [filterFor([NAMED_INDIVIDUAL_ROLE])])

    const { payload } = await evaluate({ principal: SERVICE_PRINCIPAL, actingRoleIds: KEY_ROLE })

    expect(payload).toEqual({ allow: true })
  })

  test("a key that acts for a disabled person is refused instead of judged on its own roles", async () => {
    setRows("user", [user(PRINCIPAL, { enabled: false })])
    setRows("policy", [filterFor([NAMED_INDIVIDUAL_ROLE])])

    const { response } = await evaluate({ principal: PRINCIPAL, actingRoleIds: KEY_ROLE })

    expect(response.status).toBe(403)
    expect(response.headers.get("x-ellmgate-error-code")).toBe("user_disabled")
  })

  test("a key that acts for a deleted person is refused instead of judged on its own roles", async () => {
    setRows("user", [])
    setRows("policy", [filterFor([GROUP_ROLE])])

    const { response } = await evaluate({ principal: PRINCIPAL, actingRoleIds: KEY_ROLE })

    expect(response.status).toBe(403)
    expect(response.headers.get("x-ellmgate-error-code")).toBe("user_disabled")
  })
})

afterAll(() => {
  mock.restore()
})
