import { beforeEach, describe, expect, mock, test } from "bun:test"
import { agentPersonaTable, tenantTable } from "#schema"
import { EnterpriseEditionRequired } from "#lib/server/enterprise/errors.ts"

type Row = Record<string, unknown>

const store = new Map<unknown, Row[]>()
let generatedIds = 0

function rowsFor(table: unknown): Row[] {
  return store.get(table) ?? []
}

function nextGeneratedId(): string {
  generatedIds += 1
  return `00000000-0000-4000-8000-${String(generatedIds).padStart(12, "0")}`
}

function settle<T>(result: () => T) {
  return {
    then<R1 = T, R2 = never>(
      resolve?: ((value: T) => R1 | PromiseLike<R1>) | null,
      reject?: ((reason: unknown) => R2 | PromiseLike<R2>) | null,
    ): Promise<R1 | R2> {
      return Promise.resolve().then(result).then(resolve, reject)
    },
  }
}

function selectChain(table: unknown) {
  const chain = {
    where: () => chain,
    limit: () => chain,
    ...settle(() => rowsFor(table)),
  }
  return chain
}

function insertChain(table: unknown, values: Row | Row[]) {
  const incoming = (Array.isArray(values) ? values : [values]).map((row) => ({
    ...row,
    id: typeof row.id === "string" ? row.id : nextGeneratedId(),
  }))
  store.set(table, [...rowsFor(table), ...incoming])
  const returned = () => incoming.map((row) => ({ id: row.id }))
  const chain = {
    onConflictDoNothing: () => chain,
    onConflictDoUpdate: () => chain,
    returning: () => settle(returned),
    ...settle(returned),
  }
  return chain
}

function fakeDb() {
  const executor = {
    select: () => ({ from: (table: unknown) => selectChain(table) }),
    insert: (table: unknown) => ({ values: (values: Row | Row[]) => insertChain(table, values) }),
    update: () => ({ set: () => ({ where: () => settle(() => []) }) }),
    transaction: async <T>(work: (tx: typeof executor) => Promise<T>) => work(executor),
  }
  return executor
}

mock.module("#db", () => ({ db: fakeDb }))
import * as actualSigningSecret from "./signing-secret"
mock.module("./signing-secret", () => ({
  ...actualSigningSecret,
  generateAuditSigningKey: async () => ({ plaintext: "p", encrypted: "e" }),
}))
mock.module("./evaluations-lifecycle", () => ({ seedDefaultEvalSuitesIfInstalled: async () => "edition_absent" }))
let personaDefaults: unknown = null
mock.module("#lib/server/enterprise-loader.ts", () => ({
  isEnterpriseEditionRequired: (error: unknown) => error instanceof EnterpriseEditionRequired,
}))
mock.module("#lib/server/enterprise/loaders/agent-config-extensions.ts", () => ({
  loadOptionalAgentConfigExtensions: async () =>
    personaDefaults === null ? null : { sectionSources: [], personaDefaultSources: [async () => personaDefaults] },
}))
mock.module("./activation-registration", () => ({ mintActivationRegistrationTokenForTenant: async () => null }))
mock.module("./server-logger", () => ({
  logger: { info: () => {}, warn: () => {}, debug: () => {}, error: () => {} },
}))

const { ensureTenant } = await import("./auto-provision")

const SYNTHETIC_DIRECTORY_ID = "11111111-2222-4333-8444-555555555555"
const OTHER_DIRECTORY_ID = "22222222-3333-4444-8555-666666666666"
const REQUESTING_DIRECTORY_ID = "44444444-5555-4666-8777-888888888888"
const REQUESTED_TENANT_ID = "33333333-4444-4555-8666-777777777777"
const COMMUNITY_SEED_DIRECTORY_ID = "55555555-6666-4777-8888-999999999999"
const ENTERPRISE_SEED_DIRECTORY_ID = "66666666-7777-4888-9999-aaaaaaaaaaaa"
const BUILT_IN_SEED_DIRECTORY_ID = "77777777-8888-4999-8aaa-bbbbbbbbbbbb"
const BOOTSTRAP_SUBJECT = "bootstrap-admin-subject"

function provisionedTenantRows(): Row[] {
  return rowsFor(tenantTable)
}

beforeEach(() => {
  store.clear()
  generatedIds = 0
  personaDefaults = null
})

describe("ensureTenant directory handling", () => {
  test.each([SYNTHETIC_DIRECTORY_ID, OTHER_DIRECTORY_ID])(
    "provisions directory %s with a generated tenant id and no forced identity",
    async (directoryId) => {
      const tenantId = await ensureTenant(directoryId, "entra", [], BOOTSTRAP_SUBJECT)

      const rows = provisionedTenantRows()
      expect(rows).toHaveLength(1)
      expect(rows[0]?.id).toBe(tenantId)
      expect(tenantId).not.toBe(directoryId)
      expect(rows[0]?.idpDirectoryId).toBe(directoryId)
      expect(rows[0]?.entraDirectoryId).toBe(directoryId)
      expect(rows[0]?.isDeploymentTenant).toBe(true)
    },
  )

  test("honours an explicitly requested tenant id for any directory", async () => {
    const tenantId = await ensureTenant(REQUESTING_DIRECTORY_ID, "entra", [], BOOTSTRAP_SUBJECT, {
      tenantId: REQUESTED_TENANT_ID,
    })

    expect(tenantId).toBe(REQUESTED_TENANT_ID)
    expect(provisionedTenantRows()[0]?.id).toBe(REQUESTED_TENANT_ID)
  })
})

function seededPermission(name: string): Record<string, unknown> | undefined {
  const row = rowsFor(agentPersonaTable).find((persona) => persona.name === name)
  return row?.permission as Record<string, unknown> | undefined
}

describe("default persona permission seeds", () => {
  test("Community seeds no extension permission", async () => {
    await ensureTenant(COMMUNITY_SEED_DIRECTORY_ID, "entra", [], BOOTSTRAP_SUBJECT)
    for (const persona of rowsFor(agentPersonaTable)) {
      expect(Object.keys(persona.permission as Record<string, unknown>)).not.toContain("extension_lookup")
    }
    expect(seededPermission("plan")).toBeDefined()
  })

  test("seeds only the built-in persona rows; the engine ships the former console seeds", async () => {
    await ensureTenant(BUILT_IN_SEED_DIRECTORY_ID, "entra", [], BOOTSTRAP_SUBJECT)
    expect(rowsFor(agentPersonaTable).map((persona) => persona.name)).toEqual(["build", "plan", "general", "explore"])
  })

  test("Enterprise contributions seed the plan and explore personas", async () => {
    personaDefaults = {
      toolCategories: [],
      permissionSeeds: { plan: { extension_lookup: "allow" }, explore: { extension_lookup: "allow" } },
    }
    await ensureTenant(ENTERPRISE_SEED_DIRECTORY_ID, "entra", [], BOOTSTRAP_SUBJECT)
    expect(seededPermission("plan")?.extension_lookup).toBe("allow")
    expect(seededPermission("explore")?.extension_lookup).toBe("allow")
    expect(seededPermission("build")?.extension_lookup).toBeUndefined()
  })
})

describe("auto-provision source", () => {
  test("has no directory-specific exemption", async () => {
    const source = await Bun.file(new URL("./auto-provision.ts", import.meta.url)).text()
    expect(source.includes("UNLIMITED_TENANT_ID")).toBe(false)
    expect(source.includes("isUnlimited")).toBe(false)
    expect(source.includes("extension_lookup")).toBe(false)
  })
})
