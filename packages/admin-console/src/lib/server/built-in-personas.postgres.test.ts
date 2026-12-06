import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test"
import { testAuditSigningKeyEnc } from "#lib/server/audit-signing-keys.test-support.ts"
import { randomUUID } from "node:crypto"
import {
  createScratchDatabase,
  scratchDatabaseName,
  scratchPostgresAvailable,
  type ScratchDatabase,
} from "#lib/server/scratch-postgres.test-fixture.ts"

const available = await scratchPostgresAvailable()
if (!available) console.warn("[built-in personas postgres] skipped: needs a local throwaway Postgres test DATABASE_URL")

mock.module("#lib/server/server-logger.ts", () => ({
  logger: { info: () => {}, error: () => {}, warn: () => {}, debug: () => {} },
}))

let scratch: ScratchDatabase | undefined
let BuiltInPersonas: typeof import("./built-in-personas").BuiltInPersonas

async function sql() {
  if (!scratch) throw new Error("scratch database missing")
  return scratch.sql
}

async function insertTenant(label: string): Promise<string> {
  const id = randomUUID()
  await (await sql())`
    INSERT INTO "tenant" ("id", "name", "slug", "entra_directory_id", "idp_directory_id", "audit_signing_key_enc")
    VALUES (${id}, ${label}, ${`${label}-${id}`}, ${id}, ${id}, ${await testAuditSigningKeyEnc()})
  `
  return id
}

async function insertPersona(tenantId: string, name: string, enabled: boolean): Promise<void> {
  await (await sql())`
    INSERT INTO "agent_persona" ("tenant_id", "name", "mode", "prompt", "enabled")
    VALUES (${tenantId}, ${name}, 'primary', 'Kept.', ${enabled})
  `
}

async function defaultPersonaName(tenantId: string): Promise<string | null> {
  const [row] = await (await sql())<{ default_persona_name: string | null }[]>`
    SELECT "default_persona_name" FROM "tenant" WHERE "id" = ${tenantId}
  `
  return row?.default_persona_name ?? null
}

async function setDefaultPersonaName(tenantId: string, name: string): Promise<void> {
  await (await sql())`UPDATE "tenant" SET "default_persona_name" = ${name} WHERE "id" = ${tenantId}`
}

async function personas(tenantId: string) {
  return (await sql())<{ name: string; enabled: boolean; prompt: string }[]>`
    SELECT "name", "enabled", "prompt" FROM "agent_persona" WHERE "tenant_id" = ${tenantId} ORDER BY "name"
  `
}

describe.skipIf(!available)("BuiltInPersonas.ensure (real Postgres)", () => {
  beforeAll(async () => {
    scratch = await createScratchDatabase(scratchDatabaseName("builtin_personas"), () => true)
    await scratch.migrate()
    process.env.DATABASE_URL = scratch.url
    BuiltInPersonas = (await import("./built-in-personas")).BuiltInPersonas
  }, 180_000)

  afterAll(async () => {
    await scratch?.drop()
  }, 60_000)

  test("restores missing built-in personas and leaves existing rows as they are", async () => {
    const tenant = await insertTenant("restore")
    await insertPersona(tenant, "plan", false)
    await insertPersona(tenant, "helper", true)
    expect(await BuiltInPersonas.ensure(tenant)).toEqual(["build", "general", "explore"])
    const rows = await personas(tenant)
    expect(rows.map((row) => row.name)).toEqual(["build", "explore", "general", "helper", "plan"])
    expect(rows.find((row) => row.name === "plan")).toMatchObject({ enabled: false, prompt: "Kept." })
    expect(rows.find((row) => row.name === "build")?.enabled).toBe(true)
  })

  test("is idempotent and never duplicates a built-in under concurrent runs", async () => {
    const tenant = await insertTenant("concurrent")
    const restored = await Promise.all(Array.from({ length: 6 }, () => BuiltInPersonas.ensure(tenant)))
    expect(restored.flat().sort()).toEqual(["build", "explore", "general", "plan"])
    expect(await BuiltInPersonas.ensure(tenant)).toEqual([])
    expect((await personas(tenant)).map((row) => row.name)).toEqual(["build", "explore", "general", "plan"])
  })

  test("keeps the agent that was the default when restoring a built-in would change it", async () => {
    const tenant = await insertTenant("keep-default")
    await insertPersona(tenant, "plan", true)
    expect(await BuiltInPersonas.ensure(tenant)).toEqual(["build", "general", "explore"])
    expect(await defaultPersonaName(tenant)).toBe("plan")
  })

  test("leaves the tenant's own fallback persona as the default without recording it", async () => {
    const tenant = await insertTenant("own-fallback")
    await insertPersona(tenant, "conformance", true)
    await BuiltInPersonas.ensure(tenant)
    expect(await defaultPersonaName(tenant)).toBeNull()
  })

  test("never overrides an explicit organisation default", async () => {
    const tenant = await insertTenant("explicit-default")
    await insertPersona(tenant, "plan", true)
    await setDefaultPersonaName(tenant, "build")
    await BuiltInPersonas.ensure(tenant)
    expect(await defaultPersonaName(tenant)).toBe("build")
  })

  test("only touches the tenant it is given", async () => {
    const home = await insertTenant("home")
    const other = await insertTenant("other")
    await BuiltInPersonas.ensure(home)
    expect(await personas(other)).toEqual([])
  })
})
