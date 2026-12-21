import { afterAll, describe, expect, mock, test } from "bun:test"
import { PgDialect } from "drizzle-orm/pg-core"
import { SQL, Table, getTableName, is } from "drizzle-orm"
import * as actualModelsDev from "#lib/server/models-dev.ts"
import * as actualRuntimeEnv from "#runtime-env"
import { modelsDevFixture } from "#lib/server/model-limits.test-fixture.ts"
import { ManagedConfigV2 } from "@vindcom/platform-core/config/managed-config-v2"

const TENANT_ID = "c0f1e7a9-0000-4000-8000-000000000001"
const USER_ID = "c0f1e7a9-0000-4000-8000-000000000002"
const ROLE_ID = "c0f1e7a9-0000-4000-8000-000000000003"
const NOW = new Date("2026-11-01T00:00:00.000Z")

type FixtureRow = Record<string, unknown>

const FIXTURES: ReadonlyMap<string, readonly FixtureRow[]> = new Map([
  [
    "tenant",
    [
      {
        id: TENANT_ID,
        name: "ETag guard",
        slug: "etag-guard",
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
      },
    ],
  ],
  ["user", [{ id: USER_ID, idpUserId: "local:guard@ellmgate.invalid" }]],
  ["role", [{ id: ROLE_ID, tenantId: TENANT_ID, name: "guard-role", applicability: "all", permissions: {} }]],
  [
    "sandbox_policy",
    [
      {
        id: "c0f1e7a9-0000-4000-8000-000000000004",
        tenantId: TENANT_ID,
        scope: "hostname",
        scopeId: "build-01",
        mode: "strict",
        allowNetwork: false,
        allowHosts: [],
        allowPaths: [],
        updatedAt: NOW,
      },
    ],
  ],
  [
    "token_limit",
    [
      {
        id: "c0f1e7a9-0000-4000-8000-000000000005",
        tenantId: TENANT_ID,
        name: "guard-limit",
        target: "global",
        roleId: null,
        departmentId: null,
        period: "monthly",
        limitType: "tokens",
        maxTokens: 1000,
        maxCostMicroCents: null,
        startsAt: new Date("2026-01-01T00:00:00.000Z"),
        endsAt: null,
        enabled: true,
        createdAt: NOW,
        updatedAt: NOW,
      },
    ],
  ],
])

const dialect = new PgDialect()
const recorded = { reads: new Set<string>() }

const READ_SOURCES = new Set(["from", "innerJoin", "leftJoin", "rightJoin", "fullJoin", "crossJoin"])

function sourceName(source: unknown): string | undefined {
  return is(source, Table) ? getTableName(source) : undefined
}

function chain(record: boolean): object {
  const state = { table: "" }
  const rows = (): FixtureRow[] => (FIXTURES.get(state.table) ?? []).map((row) => ({ ...row }))
  const node: object = new Proxy(function chainNode() {}, {
    get(_target, prop) {
      if (prop === "then")
        return (ok: (value: FixtureRow[]) => unknown, bad: (reason: unknown) => unknown) =>
          Promise.resolve(record ? rows() : []).then(ok, bad)
      if (prop === "catch")
        return (bad: (reason: unknown) => unknown) => Promise.resolve(record ? rows() : []).catch(bad)
      if (prop === "finally") return (done: () => void) => Promise.resolve(record ? rows() : []).finally(done)
      if (typeof prop === "symbol") return undefined
      if (record && READ_SOURCES.has(prop))
        return (source: unknown) => {
          const name = sourceName(source)
          if (name) {
            recorded.reads.add(name)
            state.table = state.table === "" ? name : state.table
          }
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
        if (prop === "execute")
          return async (query: unknown) => {
            recorded.reads.add(`raw:${is(query, SQL) ? dialect.sqlToQuery(query).sql : String(query)}`)
            return []
          }
        throw new Error(`the ETag guard fake database has no ${String(prop)}`)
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
    ADMIN_CONSOLE_URL: "https://console.etag-guard.invalid",
    GATEWAY_URL: "https://gateway.etag-guard.invalid",
  }),
}))

const { resolveConfigCaller } = await import("./config-caller")
const { buildManagedConfig, computeAgentConfigEtag } = await import("./managed-config-builder")

const AUTH = {
  tenantId: TENANT_ID,
  userId: USER_ID,
  subjectSpace: "console" as const,
  email: "guard@ellmgate.invalid",
  roles: [],
  session: null,
}

const LIVE_USAGE =
  "Usage limits carry live counters that change on every request; the heartbeat refreshes them and the gateway enforces the limit, so they must not move the ETag."

const CALLER_DEPARTMENTS =
  "The caller's departments are resolved per request in resolveConfigCaller, for usage limits and persona availability; the audience part of the ETag carries them, and the heartbeat refreshes the usage counters."

const TENANT_DATA_KEY =
  "The tenant data key only unwraps the sealed audit fingerprint key; rotating it reseals the same key, so the body does not change."

const READ_ONLY_BY_THE_BODY: Readonly<Record<string, string>> = {
  user: "The caller's own user row only identifies the subject; the role membership digest and the AGENTS.md subject digest cover what it selects.",
  user_department_membership: CALLER_DEPARTMENTS,
  department: CALLER_DEPARTMENTS,
  token_usage_event: LIVE_USAGE,
  token_limit_reservation: LIVE_USAGE,
  audit_fingerprint_key:
    "Keys are only ever added, never edited, and adding one moves the tenant's updatedAt, which is an ETag input.",
  tenant_data_key: TENANT_DATA_KEY,
  elevated_execution_entry:
    "Entries are resolved per caller in resolveConfigCaller; the resolved elevated execution section, its deciding entry and the proved activation are the ETag part, which also moves when an entry expires.",
}

function isKeyRingSchemaProbe(read: string): boolean {
  return read.startsWith("raw:") && read.includes("to_regclass('tenant_data_key_version')")
}

async function readsOf(run: () => Promise<unknown>): Promise<ReadonlySet<string>> {
  recorded.reads = new Set()
  await run()
  return new Set(recorded.reads)
}

async function guardCaller() {
  const caller = await resolveConfigCaller(AUTH)
  if (!caller) throw new Error("the guard tenant must resolve")
  return caller
}

async function auditTrailCaller() {
  const caller = await guardCaller()
  return {
    ...caller,
    licenseCtx: { ...caller.licenseCtx, features: { ...caller.licenseCtx.features, auditTrail: true } },
  }
}

async function bodyReads(): Promise<ReadonlySet<string>> {
  return readsOf(async () => {
    const caller = await auditTrailCaller()
    await buildManagedConfig({ ...caller, idpUserId: USER_ID, hostname: "build-01", seedDefaults: false })
  })
}

async function etagReads(): Promise<ReadonlySet<string>> {
  const caller = await auditTrailCaller()
  return readsOf(() => computeAgentConfigEtag(TENANT_ID, caller.licenseCtx, caller.agentsMd, caller.auditRecording))
}

describe("device config ETag inputs", () => {
  test("every table the signed device config reads is an ETag input or is listed with a reason", async () => {
    const body = await bodyReads()
    const etag = await etagReads()

    expect(
      [...body].filter(
        (table) => !etag.has(table) && !(table in READ_ONLY_BY_THE_BODY) && !isKeyRingSchemaProbe(table),
      ),
    ).toEqual([])
    expect(etag.has("sandbox_policy")).toBe(true)
    expect(etag.has("agent_registration")).toBe(true)
  })

  test("every listed exception is still read by the body and is not already an ETag input", async () => {
    const body = await bodyReads()
    const etag = await etagReads()
    const listed = Object.keys(READ_ONLY_BY_THE_BODY)

    expect(listed.filter((table) => !body.has(table))).toEqual([])
    expect(listed.filter((table) => etag.has(table))).toEqual([])
  })
})

describe("device config elevated execution", () => {
  test("the ETag moves when the resolved elevated execution section changes and holds when it does not", async () => {
    const caller = await auditTrailCaller()
    const etagFor = (part: string) =>
      computeAgentConfigEtag(TENANT_ID, caller.licenseCtx, caller.agentsMd, caller.auditRecording, part)
    const refused = await etagFor(caller.elevatedExecution.etagPart)
    expect(await etagFor(caller.elevatedExecution.etagPart)).toBe(refused)
    expect(await etagFor("elevated:allow:controls:subject:thumb:activation:entry")).not.toBe(refused)
  })

  test("every signed device config carries the elevated execution section and the engine contract", async () => {
    const caller = await guardCaller()
    const built = await buildManagedConfig({ ...caller, idpUserId: USER_ID, hostname: "build-01", seedDefaults: false })
    expect(built.body.elevatedExecution).toEqual({
      mode: "refuse",
      privilegeEscalation: "deny",
      boundTo: { subject: USER_ID, deviceKeyThumbprint: null },
    })
    expect(built.body.requiredEngineContract).toBe(ManagedConfigV2.ENGINE_CONTRACT)
  })
})

describe("device config persona audience", () => {
  test("the ETag moves when the caller's user, roles or departments change and holds when they do not", async () => {
    const caller = await auditTrailCaller()
    const etagFor = (audience: string) =>
      computeAgentConfigEtag(TENANT_ID, caller.licenseCtx, caller.agentsMd, caller.auditRecording, "", audience)
    const base = await etagFor(`audience:${USER_ID};roles:${ROLE_ID};departments:`)
    expect(await etagFor(`audience:${USER_ID};roles:${ROLE_ID};departments:`)).toBe(base)
    expect(await etagFor(`audience:${USER_ID};roles:${ROLE_ID};departments:d1`)).not.toBe(base)
    expect(await etagFor(`audience:${USER_ID};roles:;departments:`)).not.toBe(base)
    expect(await etagFor(`audience:other;roles:${ROLE_ID};departments:`)).not.toBe(base)
  })

  test("the device config route and the body build use the same audience part", async () => {
    const caller = await auditTrailCaller()
    const built = await buildManagedConfig({ ...caller, idpUserId: USER_ID, hostname: "build-01", seedDefaults: false })
    expect(built.etag).toBe(caller.etag)
  })
})

describe("device config logging block", () => {
  test("the signed device config carries no logging member while no log level is set", async () => {
    const caller = await guardCaller()
    const built = await buildManagedConfig({ ...caller, idpUserId: USER_ID, hostname: "build-01", seedDefaults: false })
    expect(Object.hasOwn(built.body, "logging")).toBe(false)
    expect(JSON.stringify(built.body)).not.toContain('"logging"')
  })
})

describe("device config documents block", () => {
  test("the signed device config carries no documents member without the documentRendering licence", async () => {
    const caller = await guardCaller()
    const built = await buildManagedConfig({ ...caller, idpUserId: USER_ID, hostname: "build-01", seedDefaults: false })
    expect(Object.hasOwn(built.body, "documents")).toBe(false)
  })

  test("the signed device config turns page previews on once the licence grants document rendering", async () => {
    const caller = await guardCaller()
    const licenseCtx = {
      ...caller.licenseCtx,
      features: { ...caller.licenseCtx.features, documentRendering: true },
    }
    const built = await buildManagedConfig({
      ...caller,
      licenseCtx,
      idpUserId: USER_ID,
      hostname: "build-01",
      seedDefaults: false,
    })
    expect(built.body.documents).toEqual({ pagePreviewsToModel: true })
  })
})

afterAll(() => {
  mock.restore()
})
