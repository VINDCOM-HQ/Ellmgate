import { afterAll, describe, expect, it } from "bun:test"
import { testAuditSigningKeyEnc } from "#lib/server/audit-signing-keys.test-support.ts"
import { copyFileSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import postgres from "postgres"
import { createScratchDirSync, removeScratchDirSync } from "@vindcom/platform-core/testing/scratch-dir"
import { consoleMigrationChains, findEnterpriseConsoleMigrationsDir } from "./enterprise-console-migrations"
import {
  resolveMigrationsDir,
  runMigrationChains,
  runMigrations,
  type MigrationChain,
  type Sql,
} from "./run-migrations"
import {
  createScratchDatabase,
  scratchDatabaseName,
  scratchPostgresAvailable,
  type ScratchDatabase,
} from "../src/lib/server/scratch-postgres.test-fixture"
import {
  MIGRATION_CHAIN_TIMEOUT_MS,
  SCRATCH_TEARDOWN_TIMEOUT_MS,
} from "../src/lib/server/pg-test-timeouts.test-fixture"

const APP_ROOT = join(import.meta.dir, "..")
const available = await scratchPostgresAvailable()
const enterpriseDir = await findEnterpriseConsoleMigrationsDir(APP_ROOT)
const COMMUNITY_DIR = resolveMigrationsDir(APP_ROOT)
const OBSERVABILITY_SPLIT = "0075_add-observability-platform"
const ENTERPRISE_OBSERVABILITY = "ee-0002_observability_dashboards_alerts"
const ENTERPRISE_EVALUATIONS = "ee-0003_evaluations"
const ENTERPRISE_BOT_HOSTS = "ee-0004_bot_hosts"
const BOT_HOSTS_SPLIT = "0226_bot_hosts"
const LEGACY_ALERT_EVAL_STATE = "0077_alert-eval-state"
const LEGACY_ALERT_WEBHOOK_SECRET = "0199_alert_rule_webhook_secret"
const ALERT_RULE_FINAL_COLUMNS = ["last_evaluated_at", "last_fired_at", "cooldown_minutes", "webhook_secret_enc"]
const LEGACY_SQL: Readonly<Record<string, string>> = {
  [LEGACY_ALERT_EVAL_STATE]: [
    'ALTER TABLE "alert_rule" ADD COLUMN IF NOT EXISTS "last_evaluated_at" timestamp with time zone;',
    'ALTER TABLE "alert_rule" ADD COLUMN IF NOT EXISTS "last_fired_at" timestamp with time zone;',
    'ALTER TABLE "alert_rule" ADD COLUMN IF NOT EXISTS "cooldown_minutes" integer NOT NULL DEFAULT 15;',
    'CREATE INDEX IF NOT EXISTS "alert_event_rule_status_fired_idx" ON "alert_event" ("rule_id", "status", "fired_at");',
  ].join("\n"),
  [LEGACY_ALERT_WEBHOOK_SECRET]: 'ALTER TABLE "alert_rule" ADD COLUMN IF NOT EXISTS "webhook_secret_enc" text;',
}
const LEGACY_TENANT = "c0000000-0000-4000-8000-0000000000a1"

if (!available) console.warn("[migration-chains.pg] skipped — needs a reachable local test DATABASE_URL")

const fixtures = createScratchDirSync("mig-chain-pg-")
const scratches: ScratchDatabase[] = []

afterAll(async () => {
  for (const scratch of scratches) await scratch.drop()
  removeScratchDirSync(fixtures)
}, SCRATCH_TEARDOWN_TIMEOUT_MS)

function sqlNames(dir: string): string[] {
  return readdirSync(dir)
    .filter((file) => file.endsWith(".sql"))
    .map((file) => file.replace(/\.sql$/, ""))
    .sort()
}

async function trackedNames(sql: Sql): Promise<string[]> {
  const rows = await sql`SELECT name FROM "__migrations" ORDER BY name`
  return rows.map((row) => row.name as string)
}

async function relationExists(sql: Sql, relation: string): Promise<boolean> {
  const [row] = await sql`SELECT to_regclass(${`public.${relation}`}) IS NOT NULL AS present`
  return Boolean(row?.present)
}

async function pgvectorInstalled(sql: Sql): Promise<boolean> {
  return (await sql`SELECT 1 FROM pg_extension WHERE extname = 'vector'`).length > 0
}

async function freshScratch(label: string, includeMigration: (file: string) => boolean): Promise<ScratchDatabase> {
  const scratch = await createScratchDatabase(scratchDatabaseName(label), includeMigration)
  scratches.push(scratch)
  return scratch
}

function tablesMatching(dir: string, pattern: RegExp): string[] {
  const matched = readdirSync(dir)
    .filter((file) => file.endsWith(".sql"))
    .flatMap((file) => [...readFileSync(join(dir, file), "utf8").matchAll(pattern)].map((match) => match[1]!))
  return [...new Set(matched)].sort()
}

function createdTables(dir: string): string[] {
  return tablesMatching(dir, /CREATE TABLE(?: IF NOT EXISTS)? "([a-z0-9_]+)"/gi)
}

function droppedTables(dir: string): string[] {
  return tablesMatching(dir, /DROP TABLE(?: IF EXISTS)? "([a-z0-9_]+)"/gi)
}

async function columnNames(sql: Sql, table: string): Promise<string[]> {
  const rows = await sql`
    SELECT column_name FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = ${table}
  `
  return rows.map((row) => row.column_name as string)
}

function legacyEnterpriseCreates(): string {
  return readFileSync(join(enterpriseDir ?? "", `${ENTERPRISE_OBSERVABILITY}.sql`), "utf8")
    .split("\n")
    .filter(
      (line) => !line.startsWith('ALTER TABLE "alert_rule"') && !line.includes("alert_event_rule_status_fired_idx"),
    )
    .join("\n")
}

function legacyChainDir(label: string, through: string): string {
  const dir = join(fixtures.path, label)
  mkdirSync(dir, { recursive: true })
  for (const file of readdirSync(COMMUNITY_DIR).filter((name) => name.endsWith(".sql") && name <= `${through}.sql`)) {
    copyFileSync(join(COMMUNITY_DIR, file), join(dir, file))
  }
  const community0075 = readFileSync(join(COMMUNITY_DIR, `${OBSERVABILITY_SPLIT}.sql`), "utf8")
  writeFileSync(join(dir, `${OBSERVABILITY_SPLIT}.sql`), `${community0075}\n${legacyEnterpriseCreates()}`)
  for (const [name, content] of Object.entries(LEGACY_SQL)) {
    if (`${name}.sql` <= `${through}.sql`) writeFileSync(join(dir, `${name}.sql`), content)
  }
  return dir
}

async function seedLegacyAlertRule(sql: Sql): Promise<void> {
  await sql`
    INSERT INTO "tenant" ("id", "name", "slug", "entra_directory_id", "idp_directory_id", "audit_signing_key_enc")
    VALUES (${LEGACY_TENANT}, 'legacy-alerts', 'legacy-alerts', ${LEGACY_TENANT}, ${LEGACY_TENANT}, ${await testAuditSigningKeyEnc()}) ON CONFLICT DO NOTHING
  `
  await sql`
    INSERT INTO "alert_rule" ("tenant_id", "name", "rule_type", "threshold")
    VALUES (${LEGACY_TENANT}, 'legacy rule', 'error_rate', 5)
  `
}

async function upgradeLegacy(label: string, through: string): Promise<Sql> {
  const scratch = await freshScratch(label, () => false)
  await runMigrations(scratch.sql, {
    migrationsDir: legacyChainDir(label, through),
    logPrefix: "[test]",
  })
  await seedLegacyAlertRule(scratch.sql)
  await runMigrationChains(scratch.sql, await consoleMigrationChains(APP_ROOT), {
    logPrefix: "[test]",
  })
  return scratch.sql
}

async function expectFinalAlertShape(sql: Sql): Promise<void> {
  const columns = await columnNames(sql, "alert_rule")
  expect(ALERT_RULE_FINAL_COLUMNS.filter((column) => !columns.includes(column))).toEqual([])
  expect(await relationExists(sql, "alert_event_rule_status_fired_idx")).toBe(true)
  const dropped = droppedTables(enterpriseDir ?? "")
  for (const table of createdTables(enterpriseDir ?? "")) {
    expect(`${table}:${await relationExists(sql, table)}`).toBe(`${table}:${!dropped.includes(table)}`)
  }
}

function fixtureChainDir(label: string, files: Record<string, string>): string {
  const dir = join(fixtures.path, label)
  mkdirSync(dir, { recursive: true })
  for (const [file, content] of Object.entries(files)) writeFileSync(join(dir, file), content)
  return dir
}

describe.skipIf(!available)("console migration chains on a scratch database", () => {
  it(
    "applies the Community chain alone cleanly on a fresh database",
    async () => {
      const scratch = await freshScratch("chain_community", () => true)
      await scratch.migrate()
      const tracked = new Set(await trackedNames(scratch.sql))
      const community = sqlNames(resolveMigrationsDir(APP_ROOT))
      const untracked = community.filter((name) => !tracked.has(name))
      if (await pgvectorInstalled(scratch.sql)) expect(untracked).toEqual([])
      expect(tracked.size).toBeGreaterThan(100)
      expect([...tracked].filter((name) => !community.includes(name))).toEqual([])
      const enterpriseTables = enterpriseDir ? createdTables(enterpriseDir) : []
      const present: string[] = []
      for (const table of enterpriseTables) if (await relationExists(scratch.sql, table)) present.push(table)
      expect(present).toEqual([])
      expect(await relationExists(scratch.sql, "application_log")).toBe(true)
      expect(await relationExists(scratch.sql, "metric_daily")).toBe(true)
      expect(tracked.has(BOT_HOSTS_SPLIT)).toBe(true)
      expect(await relationExists(scratch.sql, "bot_revocation_event")).toBe(true)
      expect(await relationExists(scratch.sql, "enrollment_token_bot_host_idx")).toBe(false)
    },
    MIGRATION_CHAIN_TIMEOUT_MS,
  )

  it.skipIf(!enterpriseDir)(
    "applies the Community chain then the Enterprise chain with zero failures, twice",
    async () => {
      const scratch = await freshScratch("chain_all", () => true)
      await scratch.migrate({ chains: "all" })
      const first = await trackedNames(scratch.sql)
      const expected = new Set([...sqlNames(resolveMigrationsDir(APP_ROOT)), ...sqlNames(enterpriseDir ?? "")])
      expect(first.filter((name) => !expected.has(name))).toEqual([])
      expect(first).toContain(ENTERPRISE_OBSERVABILITY)
      expect(first).toContain(ENTERPRISE_EVALUATIONS)
      expect(first).toContain(BOT_HOSTS_SPLIT)
      expect(first).toContain(ENTERPRISE_BOT_HOSTS)
      expect(await relationExists(scratch.sql, "eval_run_status_lease_idx")).toBe(true)
      expect(first.filter((name) => name in LEGACY_SQL)).toEqual([])
      await expectFinalAlertShape(scratch.sql)
      await scratch.migrate({ chains: "all" })
      expect(await trackedNames(scratch.sql)).toEqual(first)
    },
    MIGRATION_CHAIN_TIMEOUT_MS,
  )

  it.skipIf(!enterpriseDir)(
    "upgrades a database that ran the single-chain 0075, 0077 and 0199 without failing or losing rows",
    async () => {
      const sql = await upgradeLegacy("chain_legacy_0199", LEGACY_ALERT_WEBHOOK_SECRET)
      const tracked = await trackedNames(sql)
      expect(tracked).toContain(ENTERPRISE_OBSERVABILITY)
      expect(tracked).toContain(LEGACY_ALERT_WEBHOOK_SECRET)
      await expectFinalAlertShape(sql)
      const rules = await sql`SELECT "name", "cooldown_minutes" FROM "alert_rule" WHERE "tenant_id" = ${LEGACY_TENANT}`
      expect(rules.map((row) => ({ name: row.name, cooldown: Number(row.cooldown_minutes) }))).toEqual([
        { name: "legacy rule", cooldown: 15 },
      ])
    },
    MIGRATION_CHAIN_TIMEOUT_MS,
  )

  it.skipIf(!enterpriseDir)(
    "brings a database that stopped after the single-chain 0075 to the final alert shape",
    async () => {
      const sql = await upgradeLegacy("chain_legacy_0075", OBSERVABILITY_SPLIT)
      const tracked = await trackedNames(sql)
      expect(tracked).toContain(ENTERPRISE_OBSERVABILITY)
      expect(tracked.filter((name) => name in LEGACY_SQL)).toEqual([])
      await expectFinalAlertShape(sql)
      const rules = await sql`SELECT "webhook_secret_enc" FROM "alert_rule" WHERE "tenant_id" = ${LEGACY_TENANT}`
      expect(rules.map((row) => row.webhook_secret_enc)).toEqual([null])
    },
    MIGRATION_CHAIN_TIMEOUT_MS,
  )

  it(
    "refuses colliding chains before touching the database",
    async () => {
      const scratch = await freshScratch("chain_collision", () => false)
      const probe = 'CREATE TABLE "chain_collision_probe" ("id" integer PRIMARY KEY);'
      const chains: MigrationChain[] = [
        { name: "community", dir: fixtureChainDir("community", { "0001_probe.sql": probe }) },
        { name: "enterprise", dir: fixtureChainDir("enterprise", { "0001_probe.sql": probe }) },
      ]
      await expect(runMigrationChains(scratch.sql, chains, { logPrefix: "[test]" })).rejects.toThrow(
        'Migration "0001_probe" is in more than one chain: community, enterprise',
      )
      expect(await relationExists(scratch.sql, "__migrations")).toBe(false)
      expect(await relationExists(scratch.sql, "chain_collision_probe")).toBe(false)
    },
    MIGRATION_CHAIN_TIMEOUT_MS,
  )

  it(
    "applies each migration once, so a second boot re-runs nothing and a dropped column stays dropped",
    async () => {
      const scratch = await freshScratch("chain_once", () => false)
      const dir = fixtureChainDir("once", {
        "0001_create.sql": 'CREATE TABLE "chain_once_probe" ("id" serial PRIMARY KEY, "retired" integer);',
        "0002_seed.sql": 'INSERT INTO "chain_once_probe" ("retired") VALUES (1);',
        "0003_drop.sql": 'ALTER TABLE "chain_once_probe" DROP COLUMN "retired";',
      })
      const first = await runMigrations(scratch.sql, { migrationsDir: dir, ensurePgvector: false, logPrefix: "[test]" })
      expect(first.pendingApplied).toEqual(["0001_create", "0002_seed", "0003_drop"])
      const second = await runMigrations(scratch.sql, {
        migrationsDir: dir,
        ensurePgvector: false,
        logPrefix: "[test]",
      })
      expect(second.pendingApplied).toEqual([])
      expect(await scratch.sql`SELECT count(*)::int AS n FROM "chain_once_probe"`).toEqual([{ n: 1 }])
      expect(await columnNames(scratch.sql, "chain_once_probe")).toEqual(["id"])
    },
    MIGRATION_CHAIN_TIMEOUT_MS,
  )

  it(
    "fails loudly on a duplicate-object error instead of treating the statement as already applied",
    async () => {
      const scratch = await freshScratch("chain_duplicate", () => false)
      const dir = fixtureChainDir("duplicate", {
        "0001_create.sql": 'CREATE TABLE "chain_duplicate_probe" ("id" integer PRIMARY KEY);',
        "0002_again.sql": 'CREATE TABLE "chain_duplicate_probe" ("id" integer PRIMARY KEY);',
      })
      await expect(
        runMigrations(scratch.sql, { migrationsDir: dir, ensurePgvector: false, logPrefix: "[test]" }),
      ).rejects.toThrow("Migration failed: 0002_again")
      expect(await trackedNames(scratch.sql)).toEqual(["0001_create"])
    },
    MIGRATION_CHAIN_TIMEOUT_MS,
  )

  it(
    "stops at the first failing migration and applies nothing after it",
    async () => {
      const scratch = await freshScratch("chain_failure", () => false)
      const dir = fixtureChainDir("failure", {
        "0001_fail.sql": "SELECT 1 / 0;",
        "0002_after.sql": 'CREATE TABLE "chain_failure_probe" ("id" integer PRIMARY KEY);',
      })
      await expect(
        runMigrations(scratch.sql, { migrationsDir: dir, ensurePgvector: false, logPrefix: "[test]" }),
      ).rejects.toThrow("Migration failed: 0001_fail")
      expect(await trackedNames(scratch.sql)).toEqual([])
      expect(await relationExists(scratch.sql, "chain_failure_probe")).toBe(false)
    },
    MIGRATION_CHAIN_TIMEOUT_MS,
  )

  it(
    "lets two instances boot at once and applies every migration exactly once",
    async () => {
      const scratch = await freshScratch("chain_concurrent", () => false)
      const dir = fixtureChainDir("concurrent", {
        "0001_create.sql": 'CREATE TABLE "chain_concurrent_probe" ("id" serial PRIMARY KEY);',
        "0002_seed.sql": 'INSERT INTO "chain_concurrent_probe" DEFAULT VALUES;',
      })
      const other = postgres(scratch.url, { max: 1, onnotice: () => {} })
      try {
        const options = { migrationsDir: dir, ensurePgvector: false, logPrefix: "[test]" }
        const runs = await Promise.all([runMigrations(scratch.sql, options), runMigrations(other, options)])
        expect(runs.flatMap((run) => run.pendingApplied).sort()).toEqual(["0001_create", "0002_seed"])
        expect(await scratch.sql`SELECT count(*)::int AS n FROM "chain_concurrent_probe"`).toEqual([{ n: 1 }])
      } finally {
        await other.end()
      }
    },
    MIGRATION_CHAIN_TIMEOUT_MS,
  )
})
