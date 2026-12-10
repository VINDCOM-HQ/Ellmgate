import { beforeEach, describe, expect, it, mock } from "bun:test"
import type { ConsoleChangeHistory } from "@vindcom/platform-core/enterprise-contracts/console-change-history"
import * as actualDb from "#db"
import { CONSOLE_CHANGE_RESTORE_PERMISSIONS } from "#lib/access-permissions.ts"
import * as actualAuth from "#lib/server/auth.ts"
import type { AuthContext } from "#lib/server/auth.ts"
import * as actualChanges from "#lib/server/console-change.ts"

const TENANT = "a1000000-0000-4000-8000-000000000001"
const OBJECT = "b1000000-0000-4000-8000-00000000000b"

const state = {
  executed: [] as string[],
  transactions: [] as string[],
  permissions: [] as unknown[],
  recorded: [] as Array<{ status: number; change: Record<string, unknown> }>,
}

mock.module("#db", () => ({
  ...actualDb,
  db: () => ({
    execute: async (query: { queryChunks?: unknown[] }) => {
      state.executed.push(JSON.stringify(query.queryChunks ?? []))
      return []
    },
  }),
  withTenantDbTransaction: async <T>(tenantId: string, run: (tx: unknown) => Promise<T>): Promise<T> => {
    state.transactions.push(tenantId)
    return run({})
  },
}))

mock.module("#lib/server/auth.ts", () => ({
  ...actualAuth,
  requireRole: async (_request: Request, permissions: unknown) => {
    state.permissions.push(permissions)
    return { tenantId: TENANT }
  },
}))

mock.module("#lib/server/console-change.ts", () => ({
  ...actualChanges,
  recordConsoleChangeAtomically: async (
    _auth: unknown,
    _request: Request,
    status: number,
    change: Record<string, unknown>,
  ) => {
    state.recorded.push({ status, change })
  },
}))

const { createConsoleChangeRestoreHost } = await import("./console-change-restore-host")
const { restoreTarget } = await import("#lib/server/console-change-restore-targets.ts")

const historyHost: ConsoleChangeHistory.Host = {
  logger: { error: () => {}, warn: () => {}, info: () => {} },
  auditRow: async () => null,
}

const AUTH: AuthContext = { tenantId: TENANT, userId: "u", email: "admin@example.com", roles: [], session: null }

const request = new Request("http://localhost/api/v1/console-changes/x/restorations", { method: "POST" })

function change(resourceKey: string) {
  return {
    resource: "policies",
    resourceKey,
    action: "restore" as const,
    before: { name: "old" },
    after: { name: "new" },
    restoreOf: "c1000000-0000-4000-8000-00000000000c",
    details: { restoredFrom: "c1000000-0000-4000-8000-00000000000c" },
  }
}

beforeEach(() => {
  state.executed = []
  state.transactions = []
  state.permissions = []
  state.recorded = []
})

describe("console change restore host", () => {
  const host = createConsoleChangeRestoreHost(historyHost)

  it("passes the history host through and exposes the Community restore targets", () => {
    expect(host.history).toBe(historyHost)
    expect(host.restoreTarget("memory-policy")).toBe(restoreTarget("memory-policy"))
    expect(host.restoreTarget("user_password")).toBeNull()
  })

  it("checks the console change restore permissions", async () => {
    await host.requireRestorePermission(request)
    expect(state.permissions).toEqual([CONSOLE_CHANGE_RESTORE_PERMISSIONS])
  })

  it("takes a transaction-scoped advisory lock on the key", async () => {
    await host.advisoryXactLock("console-change-restore:t:policies:k")
    expect(state.executed).toHaveLength(1)
    expect(state.executed[0]).toContain("pg_advisory_xact_lock")
    expect(state.executed[0]).toContain("console-change-restore:t:policies:k")
  })

  it("runs the restore in a tenant transaction", async () => {
    expect(await host.withTenantTransaction(TENANT, async () => 7)).toBe(7)
    expect(state.transactions).toEqual([TENANT])
  })

  it("records the restore atomically and names a uuid key as the resource id", async () => {
    await host.recordRestore(AUTH, request, change(OBJECT))
    await host.recordRestore(AUTH, request, change(""))
    expect(state.recorded).toEqual([
      { status: 200, change: { ...change(OBJECT), resourceId: OBJECT } },
      { status: 200, change: change("") },
    ])
  })
})
