import { afterAll, describe, expect, mock, test } from "bun:test"
import { Table, getTableName, is } from "drizzle-orm"
import * as actualModelsDev from "#lib/server/models-dev.ts"
import * as actualRuntimeEnv from "#runtime-env"
import { modelsDevFixture } from "#lib/server/model-limits.test-fixture.ts"
import { displayOrder } from "#lib/policy-order.ts"

const TENANT_ID = "d0f1e7a9-0000-4000-8000-000000000001"
const USER_ID = "d0f1e7a9-0000-4000-8000-000000000002"
const NOW = new Date("2026-12-01T00:00:00.000Z")

type FixtureRow = Record<string, unknown>

const TENANT: FixtureRow = {
  id: TENANT_ID,
  name: "Order guard",
  slug: "order-guard",
  entraDirectoryId: TENANT_ID,
  idpDirectoryId: TENANT_ID,
  enabled: true,
  configTtlHours: 72,
  consoleIdleTimeoutMinutes: 30,
  consoleAbsoluteTimeoutHours: 12,
  agentIdleTimeoutMinutes: 30,
  agentAbsoluteTimeoutHours: 12,
  defaultPersonaName: null,
  consoleAssistantPersonaName: null,
  disabledNativeAgents: [],
  defaultAgents: null,
  policyRevision: 1,
  createdAt: NOW,
  updatedAt: NOW,
}

const state: { policies: FixtureRow[] } = { policies: [] }

function rowsOf(table: string): FixtureRow[] {
  if (table === "tenant") return [{ ...TENANT }]
  if (table === "user") return [{ id: USER_ID, idpUserId: "local:order@ellmgate.invalid" }]
  if (table === "policy") return state.policies.map((row) => ({ ...row }))
  return []
}

function chain(record: boolean): object {
  const current = { table: "" }
  const rows = (): FixtureRow[] => (record ? rowsOf(current.table) : [])
  const node: object = new Proxy(function chainNode() {}, {
    get(_target, prop) {
      if (prop === "then")
        return (ok: (value: FixtureRow[]) => unknown, bad: (reason: unknown) => unknown) =>
          Promise.resolve(rows()).then(ok, bad)
      if (prop === "catch") return (bad: (reason: unknown) => unknown) => Promise.resolve(rows()).catch(bad)
      if (prop === "finally") return (done: () => void) => Promise.resolve(rows()).finally(done)
      if (typeof prop === "symbol") return undefined
      if (prop === "from" || prop === "innerJoin" || prop === "leftJoin")
        return (source: unknown) => {
          if (current.table === "" && is(source, Table)) current.table = getTableName(source)
          return node
        }
      return () => node
    },
    apply: () => node,
  })
  return node
}

function executor(): object {
  const root: object = new Proxy(
    {},
    {
      get(_target, prop) {
        if (prop === "then" || typeof prop === "symbol") return undefined
        if (prop === "select" || prop === "selectDistinct" || prop === "selectDistinctOn") return () => chain(true)
        if (prop === "insert" || prop === "update" || prop === "delete") return () => chain(false)
        if (prop === "transaction") return async (run: (tx: object) => Promise<unknown>) => run(root)
        if (prop === "execute") return async () => []
        throw new Error(`the policy order fake database has no ${String(prop)}`)
      },
    },
  )
  return root
}

mock.module("#db", () => ({
  db: () => executor(),
  withTenantDbTransaction: async (_tenantId: string, run: (tx: object) => Promise<unknown>) => run(executor()),
}))
mock.module("#lib/server/models-dev.ts", () => modelsDevFixture({ ...actualModelsDev }))
mock.module("#runtime-env", () => ({
  ...actualRuntimeEnv,
  env: () => ({
    ADMIN_CONSOLE_URL: "https://console.order-guard.invalid",
    GATEWAY_URL: "https://gateway.order-guard.invalid",
  }),
}))

const { resolveConfigCaller } = await import("./config-caller")
const { buildManagedConfig } = await import("./managed-config-builder")

const AUTH = {
  tenantId: TENANT_ID,
  userId: USER_ID,
  subjectSpace: "console" as const,
  email: "order@ellmgate.invalid",
  roles: [],
  session: null,
}

const policy = (id: string, name: string, priority: number, action: string): FixtureRow => ({
  id,
  tenantId: TENANT_ID,
  name,
  type: "tool",
  rules: [{ permission: "bash", pattern: "git push *", action }],
  controls: [],
  onBlock: "inherit",
  roleIds: [],
  userIds: [],
  priority,
  enabled: true,
  createdAt: NOW,
  updatedAt: NOW,
})

type WireRule = { readonly permission: string; readonly pattern: string; readonly action: string }

function globMatches(text: string, glob: string): boolean {
  const escaped = glob.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".")
  return new RegExp(`^${escaped}$`, "s").test(text)
}

function engineLastMatch(rules: readonly WireRule[], permission: string, command: string): string | undefined {
  return rules.reduce<string | undefined>(
    (decided, rule) =>
      globMatches(permission, rule.permission) && globMatches(command, rule.pattern) ? rule.action : decided,
    undefined,
  )
}

async function deliveredFor(policies: FixtureRow[]): Promise<WireRule[]> {
  state.policies = policies
  const caller = await resolveConfigCaller(AUTH)
  if (!caller) throw new Error("the order guard tenant must resolve")
  const built = await buildManagedConfig({ ...caller, idpUserId: USER_ID, hostname: undefined, seedDefaults: false })
  return built.body.toolPermissions.filter((rule) => rule.permission === "bash")
}

function topOfList(policies: FixtureRow[]): string {
  const listed = displayOrder(
    policies.map((row) => ({ id: String(row.id), name: String(row.name), type: String(row.type), priority: Number(row.priority) })),
  )
  return listed[0]?.name ?? ""
}

describe("policy order is precedence, firewall style, through the config builder", () => {
  test("an allow above a block for the same command wins", async () => {
    const policies = [
      policy("d0f1e7a9-0000-4000-8000-0000000000a1", "Block pushes", 10, "deny"),
      policy("d0f1e7a9-0000-4000-8000-0000000000a2", "Release managers may push", 20, "allow"),
    ]
    expect(topOfList(policies)).toBe("Release managers may push")
    const rules = await deliveredFor(policies)
    expect(rules.map((rule) => rule.action)).toEqual(["deny", "allow"])
    expect(engineLastMatch(rules, "bash", "git push origin main")).toBe("allow")
  })

  test("a block above an allow for the same command wins", async () => {
    const policies = [
      policy("d0f1e7a9-0000-4000-8000-0000000000b1", "Pushes allowed", 10, "allow"),
      policy("d0f1e7a9-0000-4000-8000-0000000000b2", "Freeze: no pushes", 20, "deny"),
    ]
    expect(topOfList(policies)).toBe("Freeze: no pushes")
    const rules = await deliveredFor(policies)
    expect(rules.map((rule) => rule.action)).toEqual(["allow", "deny"])
    expect(engineLastMatch(rules, "bash", "git push origin main")).toBe("deny")
  })

  test("moving a policy changes the winner without changing its rules", async () => {
    const block = policy("d0f1e7a9-0000-4000-8000-0000000000c1", "Block pushes", 10, "deny")
    const allow = policy("d0f1e7a9-0000-4000-8000-0000000000c2", "Allow pushes", 20, "allow")
    const before = await deliveredFor([block, allow])
    const after = await deliveredFor([{ ...block, priority: 20 }, { ...allow, priority: 10 }])
    expect(engineLastMatch(before, "bash", "git push origin")).toBe("allow")
    expect(engineLastMatch(after, "bash", "git push origin")).toBe("deny")
  })
})

afterAll(() => {
  mock.restore()
})
