import { ApiError } from "@vindcom/platform-core/http/api-error"
import { GLOBAL_ADMINISTRATOR_PERMISSIONS } from "#lib/built-in-roles.ts"
import { effectiveConsoleFlags } from "#lib/role-permission-catalogue.ts"
import { PermissionGate } from "#lib/server/permission-gate.ts"
import { PgDialect } from "drizzle-orm/pg-core"
import { getTableName, type SQL, type Table } from "drizzle-orm"

const dialect = new PgDialect()

function snakeToCamel(value: string): string {
  return value.replace(/_([a-z])/g, (_match, letter: string) => letter.toUpperCase())
}

export function equalityFilters(condition: SQL | undefined): Array<{ key: string; value: unknown }> {
  if (!condition) return []
  const query = dialect.sqlToQuery(condition)
  return [...query.sql.matchAll(/"\w+"\."(\w+)" = \$(\d+)/g)].map((match) => ({
    key: snakeToCamel(match[1] ?? ""),
    value: query.params[Number(match[2]) - 1],
  }))
}

export function inListFilters(condition: SQL | undefined): Array<{ key: string; values: unknown[] }> {
  if (!condition) return []
  const query = dialect.sqlToQuery(condition)
  return [...query.sql.matchAll(/"\w+"\."(\w+)" in \(((?:\$\d+(?:, )?)+)\)/g)].map((match) => ({
    key: snakeToCamel(match[1] ?? ""),
    values: [...(match[2] ?? "").matchAll(/\$(\d+)/g)].map((param) => query.params[Number(param[1]) - 1]),
  }))
}

export function rowMatches(row: Record<string, unknown>, condition: SQL | undefined): boolean {
  return (
    equalityFilters(condition).every((filter) => !(filter.key in row) || row[filter.key] === filter.value) &&
    inListFilters(condition).every((filter) => !(filter.key in row) || filter.values.includes(row[filter.key]))
  )
}

export function projectRows(
  rows: readonly Record<string, unknown>[],
  projection: Record<string, unknown> | undefined,
): Record<string, unknown>[] {
  if (!projection) return rows.map((row) => ({ ...row }))
  const keys = Object.keys(projection)
  return rows.map((row) => Object.fromEntries(keys.map((key) => [key, row[key]])))
}

export const HOME_TENANT_ID = "a1000000-0000-4000-8000-000000000001"
export const FOREIGN_TENANT_ID = "f9000000-0000-4000-8000-000000000009"
export const ADMIN_USER_ID = "b1000000-0000-4000-8000-000000000001"
export const MEMBER_USER_ID = "b2000000-0000-4000-8000-000000000002"

export interface SimulatedPrincipal {
  tenantId: string
  userId: string
  email: string
  roles: string[]
  flags: Record<string, boolean>
  departmentIds?: string[]
  appOnly?: boolean
  subjectSpace?: "console" | "entra" | "idp"
}

export interface SimulatedAuthContext {
  tenantId: string
  userId: string
  subjectSpace: "console" | "entra" | "idp"
  email: string
  roles: string[]
  session: null
}

export function principal(overrides: Partial<SimulatedPrincipal> = {}): SimulatedPrincipal {
  return {
    tenantId: HOME_TENANT_ID,
    userId: MEMBER_USER_ID,
    email: "member@corp.example",
    roles: [],
    flags: {},
    ...overrides,
  }
}

export function adminPrincipal(overrides: Partial<SimulatedPrincipal> = {}): SimulatedPrincipal {
  return principal({
    userId: ADMIN_USER_ID,
    email: "admin@corp.example",
    flags: { ...GLOBAL_ADMINISTRATOR_PERMISSIONS },
    ...overrides,
  })
}

export function createAccessSimulator() {
  const state: { current: SimulatedPrincipal | null } = { current: null }

  const currentPrincipal = (): SimulatedPrincipal => {
    if (!state.current) throw new ApiError(401, "Missing or invalid authentication")
    return state.current
  }

  const contextFor = (p: SimulatedPrincipal): SimulatedAuthContext => ({
    tenantId: p.tenantId,
    userId: p.userId,
    subjectSpace: p.subjectSpace ?? "idp",
    email: p.email,
    roles: p.roles,
    session: null,
  })

  const requireAuth = async (_request: Request): Promise<SimulatedAuthContext> => contextFor(currentPrincipal())

  const rawFlags = (p: SimulatedPrincipal): Record<string, boolean> =>
    p.appOnly === true ? { ...p.flags } : { console_access: true, ...p.flags }

  const gate = (permissions: readonly string[]): SimulatedAuthContext => {
    const p = currentPrincipal()
    const verdict = PermissionGate.verdict(rawFlags(p), permissions)
    if (verdict !== "allowed") throw PermissionGate.refusal(verdict, permissions)
    return contextFor(p)
  }

  const requireRole = async (_request: Request, required: string | readonly string[]): Promise<SimulatedAuthContext> =>
    gate(typeof required === "string" ? [required] : required)

  const requirePermission = async (_request: Request, permission: string): Promise<SimulatedAuthContext> =>
    gate([permission])

  const requireAnyPermission = async (
    _request: Request,
    permissions: readonly string[],
  ): Promise<SimulatedAuthContext> => gate(permissions)

  const getMergedPermissionFlags = async (_auth: SimulatedAuthContext): Promise<Record<string, boolean>> => {
    const p = currentPrincipal()
    return p.appOnly === true ? effectiveConsoleFlags(p.flags) : { ...p.flags }
  }

  const resolveAllowedDepartmentIds = async (_auth: SimulatedAuthContext): Promise<string[] | null> => {
    const p = currentPrincipal()
    if (p.flags.view_all_usage || p.flags.manage_departments) return null
    if (!p.flags.view_department_usage) {
      throw new ApiError(403, "Insufficient permissions", "forbidden", {
        details: { permission: "view_department_usage" },
      })
    }
    if (!p.departmentIds) {
      throw new ApiError(403, "No department scope is configured for this account", "department_scope_not_configured")
    }
    return p.departmentIds
  }

  return {
    signIn(next: SimulatedPrincipal): void {
      state.current = next
    },
    signOut(): void {
      state.current = null
    },
    requireAuth,
    requireRole,
    requirePermission,
    requireAnyPermission,
    getMergedPermissionFlags,
    resolveAllowedDepartmentIds,
  }
}

export type AccessSimulator = ReturnType<typeof createAccessSimulator>

export function routeEvent(url: string, init: RequestInit = {}, params: Record<string, string> = {}) {
  return { request: new Request(url, init), url: new URL(url), params } as never
}

export interface FakeDbWrite {
  op: "insert" | "update" | "delete"
  table: string
  values?: unknown
  condition?: SQL
}

type Thenable = {
  then: (onFulfilled: (value: unknown) => unknown, onRejected?: (reason: unknown) => unknown) => Promise<unknown>
}

function thenableChain(resolveRows: () => unknown[]): Thenable & Record<string, unknown> {
  const chain: Thenable & Record<string, unknown> = {
    then: (onFulfilled, onRejected) => Promise.resolve(resolveRows()).then(onFulfilled, onRejected),
  }
  for (const method of [
    "leftJoin",
    "innerJoin",
    "orderBy",
    "limit",
    "offset",
    "groupBy",
    "returning",
    "onConflictDoNothing",
    "onConflictDoUpdate",
    "for",
  ]) {
    chain[method] = () => chain
  }
  return chain
}

export function createFakeDb(tables: Record<string, Record<string, unknown>[]>) {
  const writes: FakeDbWrite[] = []
  const rowsFor = (table: Table): Record<string, unknown>[] => tables[getTableName(table)] ?? []

  const executor = () => ({
    select: (projection?: Record<string, unknown>) => ({
      from: (table: Table) => {
        const state: { condition?: SQL } = {}
        const chain = thenableChain(() =>
          projectRows(
            rowsFor(table).filter((row) => rowMatches(row, state.condition)),
            projection,
          ),
        )
        chain.where = (condition: SQL) => {
          state.condition = condition
          return chain
        }
        return chain
      },
    }),
    insert: (table: Table) => ({
      values: (values: unknown) => {
        writes.push({ op: "insert", table: getTableName(table), values })
        const inserted = (Array.isArray(values) ? values : [values]).map((value: Record<string, unknown>) => ({
          id: crypto.randomUUID(),
          ...value,
        }))
        return thenableChain(() => inserted)
      },
    }),
    update: (table: Table) => ({
      set: (values: unknown) => ({
        where: (condition: SQL) => {
          const matched = rowsFor(table).filter((row) => rowMatches(row, condition))
          writes.push({ op: "update", table: getTableName(table), values, condition })
          return thenableChain(() => matched.map((row) => ({ ...row, ...(values as Record<string, unknown>) })))
        },
      }),
    }),
    delete: (table: Table) => ({
      where: (condition: SQL) => {
        const matched = rowsFor(table).filter((row) => rowMatches(row, condition))
        writes.push({ op: "delete", table: getTableName(table), condition })
        return thenableChain(() => matched)
      },
    }),
    execute: async (query?: SQL): Promise<unknown[]> =>
      query && /pg_try_advisory_xact_lock/.test(dialect.sqlToQuery(query).sql) ? [{ locked: true }] : [],
  })

  const db = () => ({
    ...executor(),
    transaction: async <T>(run: (tx: ReturnType<typeof executor>) => Promise<T>): Promise<T> => run(executor()),
  })

  const tenantScopes: string[] = []
  const withTenantDbTransaction = async <T>(
    tenantId: string,
    run: (tx: ReturnType<typeof executor>) => Promise<T>,
  ): Promise<T> => {
    tenantScopes.push(tenantId)
    return run(executor())
  }

  return { db, writes, withTenantDbTransaction, tenantScopes }
}
