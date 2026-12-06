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

type Row = Record<string, unknown>

interface Equality {
  readonly column: unknown
  readonly value: unknown
}

interface Query {
  readonly table: string
  readonly columns: readonly string[]
}

const fixtures = new Map<string, Row[]>()
const queries: Query[] = []

function setRows(table: string, rows: Row[]): void {
  fixtures.set(table, rows)
}

function flattenChunks(node: unknown, out: unknown[]): void {
  const candidate = node as { queryChunks?: unknown[] } | null
  if (candidate && typeof candidate === "object" && Array.isArray(candidate.queryChunks)) {
    for (const chunk of candidate.queryChunks) flattenChunks(chunk, out)
    return
  }
  out.push(node)
}

function equalityConstraints(condition: unknown): Equality[] {
  if (condition === undefined || condition === null) return []
  const flat: unknown[] = []
  flattenChunks(condition, flat)
  for (const node of flat) {
    if (is(node, StringChunk) && (node as unknown as { value: string[] }).value.join("").includes(" or ")) {
      throw new Error("the principal resolver must never disjoin key spaces")
    }
  }
  const found: Equality[] = []
  for (let index = 0; index + 2 < flat.length; index += 1) {
    const column = flat[index]
    const operator = flat[index + 1]
    const param = flat[index + 2]
    if (!is(column, Column)) continue
    if (!is(operator, StringChunk)) continue
    if ((operator as unknown as { value: string[] }).value.join("") !== " = ") continue
    if (!is(param, Param)) continue
    found.push({ column, value: (param as unknown as { value: unknown }).value })
  }
  return found
}

function constrainedColumnNames(table: unknown, constraints: readonly Equality[]): string[] {
  const columns = Object.entries(getTableColumns(table as never)) as Array<[string, unknown]>
  return constraints
    .map((constraint) => columns.find(([, column]) => column === constraint.column)?.[0])
    .filter((name): name is string => typeof name === "string")
}

function rowMatches(row: Row, table: unknown, constraints: readonly Equality[]): boolean {
  const columns = Object.entries(getTableColumns(table as never)) as Array<[string, unknown]>
  for (const constraint of constraints) {
    const entry = columns.find(([, column]) => column === constraint.column)
    if (!entry) continue
    if (row[entry[0]] !== constraint.value) return false
  }
  return true
}

function makeDb() {
  return {
    select(projection?: Record<string, unknown>) {
      let table: unknown
      let tableName = ""
      let constraints: readonly Equality[] = []
      let cap = Number.POSITIVE_INFINITY
      const builder: Record<string, unknown> = {
        from(source: unknown) {
          table = source
          tableName = getTableName(source as never)
          return builder
        },
        where(condition: unknown) {
          constraints = equalityConstraints(condition)
          return builder
        },
        limit(value: number) {
          cap = value
          return builder
        },
        orderBy: () => builder,
        then(resolve: (rows: Row[]) => unknown) {
          queries.push({ table: tableName, columns: constrainedColumnNames(table, constraints) })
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

const { resolveIdpSubjectForPrincipal } = await import("./principal-subject")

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

beforeEach(() => {
  fixtures.clear()
  queries.length = 0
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
})

describe("resolving a console principal to its IdP subject", () => {
  test("a principal resolves to the IdP subject stored on its own row", async () => {
    expect(await resolveIdpSubjectForPrincipal(TENANT, PRINCIPAL)).toBe(SUBJECT)
  })

  test("two different principals never resolve to the same subject", async () => {
    const first = await resolveIdpSubjectForPrincipal(TENANT, PRINCIPAL)
    const second = await resolveIdpSubjectForPrincipal(TENANT, COLLEAGUE_PRINCIPAL)

    expect(first).toBe(SUBJECT)
    expect(second).toBe(COLLEAGUE_SUBJECT)
    expect(first).not.toBe(second)
  })

  test("the lookup is keyed on the primary key alone, never disjoined with the IdP-subject columns", async () => {
    await resolveIdpSubjectForPrincipal(TENANT, PRINCIPAL)

    expect(queries).toHaveLength(1)
    expect(queries[0]!.table).toBe("user")
    expect([...queries[0]!.columns].sort()).toEqual(["id", "tenantId"])
  })

  test("a principal that is really an IdP subject value resolves nothing", async () => {
    setRows("user", [user(PRINCIPAL, { idpUserId: COLLEAGUE_PRINCIPAL, entraObjectId: COLLEAGUE_PRINCIPAL })])

    expect(await resolveIdpSubjectForPrincipal(TENANT, SUBJECT)).toBeNull()
  })
})

describe("failing closed", () => {
  test("an unknown principal resolves to nothing", async () => {
    expect(await resolveIdpSubjectForPrincipal(TENANT, UNKNOWN_PRINCIPAL)).toBeNull()
  })

  test("a disabled user resolves to nothing", async () => {
    expect(await resolveIdpSubjectForPrincipal(TENANT, DISABLED_PRINCIPAL)).toBeNull()
  })

  test("a blank, whitespace, null or undefined principal resolves to nothing and never queries", async () => {
    for (const candidate of ["", "   ", null, undefined]) {
      expect(await resolveIdpSubjectForPrincipal(TENANT, candidate)).toBeNull()
    }
    expect(queries).toHaveLength(0)
  })

  test("a principal that is not a UUID resolves to nothing and never queries", async () => {
    for (const candidate of [SUBJECT, "auth0|abc", "local:owner@ellmgate.invalid", "'; drop table user; --"]) {
      expect(await resolveIdpSubjectForPrincipal(TENANT, candidate)).toBeNull()
    }
    expect(queries).toHaveLength(0)
  })

  test("a row carrying a blank IdP subject resolves to nothing", async () => {
    setRows("user", [user(PRINCIPAL, { idpUserId: "   " })])

    expect(await resolveIdpSubjectForPrincipal(TENANT, PRINCIPAL)).toBeNull()
  })
})

describe("foreign-tenant negative controls", () => {
  test("a principal belonging to another tenant does not resolve in this one", async () => {
    expect(await resolveIdpSubjectForPrincipal(TENANT, FOREIGN_PRINCIPAL)).toBeNull()
  })

  test("the home principal does not resolve under a foreign tenant", async () => {
    expect(await resolveIdpSubjectForPrincipal(FOREIGN_TENANT, PRINCIPAL)).toBeNull()
  })

  test("every lookup is tenant-scoped", async () => {
    await resolveIdpSubjectForPrincipal(TENANT, PRINCIPAL)
    await resolveIdpSubjectForPrincipal(FOREIGN_TENANT, FOREIGN_PRINCIPAL)

    expect(queries).toHaveLength(2)
    for (const query of queries) expect(query.columns).toContain("tenantId")
  })
})

afterAll(() => {
  mock.restore()
})
