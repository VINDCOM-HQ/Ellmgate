import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { testAuditSigningKeyEnc } from "#lib/server/audit-signing-keys.test-support.ts"
import { randomUUID } from "node:crypto"
import { readFile } from "node:fs/promises"
import { join } from "node:path"
import postgres from "postgres"
import {
  createScratchDatabase,
  scratchDatabaseName,
  scratchPostgresAvailable,
  type ScratchDatabase,
} from "#lib/server/scratch-postgres.test-fixture.ts"
import { MIGRATION_CHAIN_TIMEOUT_MS, SCRATCH_TEARDOWN_TIMEOUT_MS } from "#lib/server/pg-test-timeouts.test-fixture.ts"
import { parseMigrationStatements } from "../../scripts/run-migrations"

const MIGRATION = "0224_managed_skill_lower_name_unique"
const INDEX = "managed_skill_tenant_lower_name_uniq"
const MIGRATIONS_DIR = join(import.meta.dir, "../../migrations")
const HOME_TENANT = randomUUID()
const OTHER_TENANT = randomUUID()
const PG_UNIQUE_VIOLATION = "23505"

const available = await scratchPostgresAvailable()
if (!available) {
  console.warn("[managed-skill-lower-name.postgres] skipped: needs a local throwaway Postgres test DATABASE_URL")
}

type Notices = string[]

let database: ScratchDatabase | undefined
let client: postgres.Sql | undefined
const notices: Notices = []

function sql(): postgres.Sql {
  if (client === undefined) throw new Error("scratch database is not ready")
  return client
}

async function applyFile(relative: string): Promise<void> {
  const content = await readFile(join(MIGRATIONS_DIR, relative), "utf8")
  for (const statement of parseMigrationStatements(content)) {
    await sql().unsafe(statement)
  }
}

async function indexExists(): Promise<boolean> {
  const rows = await sql()`SELECT to_regclass(${`public.${INDEX}`}) IS NOT NULL AS present`
  return Boolean(rows[0]?.present)
}

async function insertSkill(tenantId: string, name: string): Promise<void> {
  await sql()`
    INSERT INTO "managed_skill" ("tenant_id", "name", "description", "content")
    VALUES (${tenantId}, ${name}, 'd', 'c')
  `
}

async function skillNames(tenantId: string): Promise<string[]> {
  const rows = await sql()`
    SELECT "name" FROM "managed_skill" WHERE "tenant_id" = ${tenantId}
  `
  return rows.map((row) => row.name as string).toSorted()
}

async function uniqueViolation(run: () => Promise<void>): Promise<boolean> {
  try {
    await run()
    return false
  } catch (error) {
    return (error as { code?: unknown }).code === PG_UNIQUE_VIOLATION
  }
}

describe.skipIf(!available)("managed skill case-insensitive name index — real Postgres", () => {
  beforeAll(async () => {
    database = await createScratchDatabase(scratchDatabaseName("skill_lower_name"), (file) => file < `${MIGRATION}.sql`)
    await database.migrate()
    client = postgres(database.url, {
      max: 1,
      onnotice: (notice) => {
        notices.push(`${notice.severity}: ${notice.message}`)
      },
    })
    for (const tenant of [HOME_TENANT, OTHER_TENANT]) {
      await sql()`
        INSERT INTO "tenant" ("id", "name", "slug", "entra_directory_id", "idp_directory_id", "audit_signing_key_enc")
        VALUES (${tenant}, 'Skill names', ${`skill-names-${tenant}`}, ${tenant}, ${tenant}, ${await testAuditSigningKeyEnc()})
      `
    }
  }, MIGRATION_CHAIN_TIMEOUT_MS)

  afterAll(async () => {
    await client?.end()
    await database?.drop()
  }, SCRATCH_TEARDOWN_TIMEOUT_MS)

  test("existing case duplicates make the migration warn, skip the index and leave data unchanged", async () => {
    await insertSkill(HOME_TENANT, "Code-Review")
    await insertSkill(HOME_TENANT, "code-review")
    notices.length = 0
    await applyFile(`${MIGRATION}.sql`)
    expect(notices.some((notice) => notice.startsWith("WARNING") && notice.includes("differ only by case"))).toBe(true)
    expect(await indexExists()).toBe(false)
    expect(await skillNames(HOME_TENANT)).toEqual(["Code-Review", "code-review"])
  })

  test("once the duplicates are renamed the migration creates an enforcing index", async () => {
    await sql()`UPDATE "managed_skill" SET "name" = 'code-review-2' WHERE "tenant_id" = ${HOME_TENANT} AND "name" = 'code-review'`
    notices.length = 0
    await applyFile(`${MIGRATION}.sql`)
    expect(notices.filter((notice) => notice.startsWith("WARNING"))).toEqual([])
    expect(await indexExists()).toBe(true)
    expect(await uniqueViolation(() => insertSkill(HOME_TENANT, "CODE-REVIEW"))).toBe(true)
    expect(await skillNames(HOME_TENANT)).toEqual(["Code-Review", "code-review-2"])
  })

  test("applying the migration again is a no-op", async () => {
    await applyFile(`${MIGRATION}.sql`)
    const rows = await sql()`SELECT count(*)::int AS total FROM pg_indexes WHERE indexname = ${INDEX}`
    expect(rows[0]?.total).toBe(1)
  })

  test("the same name ignoring case is allowed in another tenant", async () => {
    await insertSkill(OTHER_TENANT, "code-review")
    expect(await skillNames(OTHER_TENANT)).toEqual(["code-review"])
  })

  test("rollback drops only the new index and the migration record", async () => {
    await sql()`INSERT INTO "__migrations" ("name") VALUES (${MIGRATION}) ON CONFLICT ("name") DO NOTHING`
    await applyFile(`rollback/${MIGRATION}.down.sql`)
    expect(await indexExists()).toBe(false)
    const recorded = await sql()`SELECT count(*)::int AS total FROM "__migrations" WHERE "name" = ${MIGRATION}`
    expect(recorded[0]?.total).toBe(0)
    const exact = await sql()`
      SELECT count(*)::int AS total FROM pg_indexes WHERE indexname = 'managed_skill_tenant_name_uniq'
    `
    expect(exact[0]?.total).toBe(1)
    await insertSkill(HOME_TENANT, "CODE-REVIEW")
    expect(await skillNames(HOME_TENANT)).toEqual(["CODE-REVIEW", "Code-Review", "code-review-2"])
  })
})
