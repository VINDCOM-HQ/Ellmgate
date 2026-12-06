import { afterAll, describe, expect, test } from "bun:test"
import { randomBytes, randomUUID } from "node:crypto"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import postgres from "postgres"
import { LanguagePolicy } from "@vindcom/platform-core/schemas/language-policy"
import { parseMigrationStatements } from "../../../scripts/run-migrations"

const repoRoot = join(import.meta.dir, "../../../../..")
const migrationsDir = join(repoRoot, "packages/admin-console/migrations")
const scratchDatabase = `admin_console_test_language_store_${randomBytes(6).toString("hex")}`

function configuredUrl(): URL | undefined {
  try {
    return new URL(process.env.DATABASE_URL ?? "")
  } catch {
    return undefined
  }
}

function databaseUrl(name: string): string {
  const url = configuredUrl()
  if (!url) throw new Error("DATABASE_URL is not configured")
  url.pathname = `/${name}`
  return url.toString()
}

async function serverReachable(): Promise<boolean> {
  if (!/test/i.test(configuredUrl()?.pathname ?? "")) return false
  const sql = postgres(databaseUrl("postgres"), { max: 1, connect_timeout: 3 })
  try {
    await sql`SELECT 1`
    return true
  } catch {
    return false
  } finally {
    await sql.end()
  }
}

const available = await serverReachable()

if (!available) {
  console.warn("[language-policy store postgres] skipped: needs reachable Postgres with a test DATABASE_URL")
}

async function prepareScratchDatabase(): Promise<string> {
  const admin = postgres(databaseUrl("postgres"), { max: 1 })
  try {
    await admin.unsafe(`CREATE DATABASE "${scratchDatabase}"`)
  } finally {
    await admin.end()
  }
  const url = databaseUrl(scratchDatabase)
  const sql = postgres(url, { max: 1, onnotice: () => {} })
  try {
    await sql`CREATE TABLE "tenant" ("id" uuid PRIMARY KEY)`
    const [createFunction] = parseMigrationStatements(
      readFileSync(join(migrationsDir, "0175_mcp_tenant_isolation_rls.sql"), "utf8"),
    )
    if (!createFunction) throw new Error("0175 no longer starts with the tenant RLS function")
    await sql.unsafe(createFunction)
    for (const statement of parseMigrationStatements(
      readFileSync(join(migrationsDir, "0193_language_policy.sql"), "utf8"),
    )) {
      await sql.unsafe(statement)
    }
  } finally {
    await sql.end()
  }
  return url
}

describe.skipIf(!available)("language policy store: real PostgreSQL", () => {
  afterAll(async () => {
    const admin = postgres(databaseUrl("postgres"), { max: 1 })
    try {
      await admin.unsafe(`DROP DATABASE IF EXISTS "${scratchDatabase}" WITH (FORCE)`)
    } finally {
      await admin.end()
    }
  }, 30_000)

  test("loads defaults, saves partial updates, upserts once per tenant and replaces from a pack", async () => {
    const url = await prepareScratchDatabase()
    process.env.DATABASE_URL = url
    const tenantA = randomUUID()
    const tenantB = randomUUID()
    const seed = postgres(url, { max: 1 })
    try {
      await seed`INSERT INTO tenant (id) VALUES (${tenantA}), (${tenantB})`
    } finally {
      await seed.end()
    }

    const store = await import("./language-policy")

    expect(await store.loadLanguagePolicy(tenantA)).toEqual({
      policy: LanguagePolicy.DEFAULTS,
      configured: false,
      updatedAt: null,
    })

    const first = await store.saveLanguagePolicy(tenantA, {
      enabled: true,
      language: "en-AU",
      spelling: "au",
      forbiddenCharacters: ["—", "—", "’"],
      forbiddenPhrases: ["delve"],
    })
    expect(first.created).toBe(true)
    expect(first.before).toEqual(LanguagePolicy.DEFAULTS)
    expect(first.after.policy).toEqual({
      ...LanguagePolicy.DEFAULTS,
      enabled: true,
      language: "en-AU",
      spelling: "au",
      forbiddenCharacters: ["—", "’"],
      forbiddenPhrases: ["delve"],
    })
    expect(first.after.configured).toBe(true)
    expect(typeof first.after.updatedAt).toBe("string")

    const second = await store.saveLanguagePolicy(tenantA, { spelling: null, styleGuide: "Short sentences." })
    expect(second.created).toBe(false)
    expect(second.before.spelling).toBe("au")
    expect(second.after.policy.spelling).toBeUndefined()
    expect(second.after.policy.styleGuide).toBe("Short sentences.")
    expect(second.after.policy.forbiddenCharacters).toEqual(["—", "’"])

    expect((await store.loadLanguagePolicy(tenantB)).configured).toBe(false)
    expect(await store.resolveManagedLanguagePolicy(tenantA)).toEqual(second.after.policy)

    const packPolicy: LanguagePolicy.Managed = {
      ...LanguagePolicy.DEFAULTS,
      language: "fr-FR",
      formality: "formal",
      enabled: true,
    }
    const replaced = await store.replaceLanguagePolicy(tenantA, packPolicy)
    expect(replaced.after.policy).toEqual(packPolicy)

    const check = postgres(url, { max: 1 })
    try {
      const [rows] = await check`SELECT count(*)::int AS rows FROM language_policy`
      expect(rows).toEqual({ rows: 1 })
    } finally {
      await check.end()
    }
  }, 60_000)
})
