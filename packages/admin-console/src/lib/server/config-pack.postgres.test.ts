import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test"
import { testAuditSigningKeyEnc } from "#lib/server/audit-signing-keys.test-support.ts"
import { createHash, randomBytes, randomUUID } from "node:crypto"
import type postgres from "postgres"
import * as actualEnv from "#runtime-env"
import { License } from "@vindcom/platform-core/schemas/license"
import {
  createScratchDatabase,
  scratchDatabaseName,
  scratchPostgresAvailable,
  type ScratchDatabase,
} from "#lib/server/scratch-postgres.test-fixture.ts"
import { MIGRATION_CHAIN_TIMEOUT_MS } from "./pg-test-timeouts.test-fixture"

const available = await scratchPostgresAvailable()
if (!available) console.warn("[config pack postgres] skipped: needs a local throwaway Postgres test DATABASE_URL")

mock.module("#runtime-env", () => ({ ...actualEnv, env: () => ({ ENCRYPTION_KEY: "d".repeat(64) }) }))
mock.module("#lib/server/license-features.ts", () => ({
  getEffectiveLicenseContext: async () => ({ features: License.DEFAULT_FEATURES.enterprise }),
  hasLicenseFeature: (ctx: { features: License.Features }, feature: License.FeatureFlagKey) =>
    License.hasFeature(ctx.features, feature),
}))

const SOURCE = randomUUID()
const TARGET = randomUUID()
const FOREIGN = randomUUID()
const APP_ROLE = `config_pack_app_${randomBytes(6).toString("hex")}`
const APP_PASSWORD = randomBytes(18).toString("hex")
const ORIGINAL_DATABASE_URL = process.env.DATABASE_URL

const ALL_SECTIONS = [
  "personas",
  "policies",
  "skills",
  "commands",
  "securityConfig",
  "webSearch",
  "memoryConfig",
  "memoryPolicy",
  "advisorConfig",
  "configLists",
  "languagePolicy",
  "agentsMdTemplates",
] as const

const SETTINGS_SECTIONS = [
  "securityConfig",
  "webSearch",
  "memoryConfig",
  "memoryPolicy",
  "advisorConfig",
  "languagePolicy",
] as const

type Row = Record<string, unknown>

const META = new Set(["id", "tenant_id", "created_at", "updated_at"])

const NOT_CARRIED: Record<string, readonly string[]> = {
  policy: ["role_ids"],
  security_config: [
    "siem_export_webhook_url",
    "siem_export_signing_secret_enc",
    "siem_export_signing_secret_rotated_at",
  ],
  agents_md_template: ["created_by", "updated_by"],
}

const SOURCE_WEBHOOK = "https://collector.example/services/collector?token=hec-secret-value"

const TABLES: ReadonlyArray<{ table: string; order: string; rls: boolean }> = [
  { table: "agent_persona", order: "name", rls: false },
  { table: "policy", order: "name", rls: false },
  { table: "managed_skill", order: "name", rls: false },
  { table: "managed_command", order: "name", rls: false },
  { table: "managed_config_list", order: "config_key", rls: false },
  { table: "security_config", order: "id", rls: false },
  { table: "web_search_policy", order: "id", rls: false },
  { table: "advisor_config", order: "id", rls: false },
  { table: "memory_config", order: "id", rls: false },
  { table: "memory_policy", order: "id", rls: true },
  { table: "language_policy", order: "id", rls: true },
  { table: "agents_md_template", order: "name", rls: true },
]

let scratch: ScratchDatabase | undefined

function appUrl(base: string): string {
  const url = new URL(base)
  url.username = APP_ROLE
  url.password = APP_PASSWORD
  return url.toString()
}

async function seedTenant(sql: ScratchDatabase["sql"], id: string, label: string): Promise<void> {
  await sql`
    INSERT INTO tenant (id, name, slug, entra_directory_id, idp_directory_id, audit_signing_key_enc)
    VALUES (${id}, ${label}, ${`config-pack-pg-${label}-${id}`}, ${id}, ${id}, ${await testAuditSigningKeyEnc()})
  `
}

async function asTenant(
  sql: ScratchDatabase["sql"],
  tenantId: string,
  run: (tx: postgres.TransactionSql) => Promise<unknown>,
): Promise<void> {
  await sql.begin(async (tx) => {
    await tx`SELECT set_config('app.tenant_id', ${tenantId}, true)`
    await run(tx)
  })
}

async function seedSource(sql: ScratchDatabase["sql"], tenantId: string, suffix: string): Promise<void> {
  await sql`
    INSERT INTO agent_persona (tenant_id, name, description, specialty, mode, prompt, color, hidden, model_strategy, model, routing_rules, permission, enabled)
    VALUES
      (${tenantId}, ${`reviewer${suffix}`}, 'Reviews', 'quality', 'primary', ${'Line one\nLine "two" ✓'}, '#ff0000', true, 'fixed', NULL,
        ${sql.json([
          {
            conditions: [
              { type: "keyword_match", operator: "matches", value: "sql" },
              { type: "message_length", operator: "gt", value: 5 },
            ],
            model: { providerId: "openai", modelId: "gpt-test" },
            priority: 1,
            label: "db",
          },
        ])},
        ${sql.json({ bash: { "git *": "allow", "*": "ask" }, edit: "deny" })}, false),
      (${tenantId}, ${`writer${suffix}`}, NULL, NULL, 'subagent', 'Write', NULL, false, 'inherit', ${sql.json({ providerId: "anthropic", modelId: "model" })}, ${sql.json([])}, ${sql.json({})}, true)
  `
  await sql`
    INSERT INTO policy (tenant_id, name, type, rules, role_ids, priority, enabled)
    VALUES
      (${tenantId}, ${`tools${suffix}`}, 'tool',
        ${sql.json([{ tool: "bash", pattern: null, nested: { a: [1, { b: null }], empty: [], text: 'ü "q"' } }])},
        ${sql.json([])}, 5, false),
      (${tenantId}, ${`empty${suffix}`}, 'model', ${sql.json([])}, ${sql.json([])}, 0, true)
  `
  await sql`
    INSERT INTO managed_skill (tenant_id, name, description, content, disabled)
    VALUES (${tenantId}, ${`code-review${suffix}`}, 'Review code', ${"# Review\n\n- step"}, false),
           (${tenantId}, ${`deploy_2${suffix}`}, 'Deploy', 'Body', true)
  `
  await sql`
    INSERT INTO managed_command (tenant_id, name, template, description, agent, model, subtask)
    VALUES (${tenantId}, ${`ship${suffix}`}, 'Ship $ARGUMENTS', NULL, 'build', NULL, true),
           (${tenantId}, ${`plan${suffix}`}, 'Plan', 'Plans', NULL, 'openai/gpt-test', NULL)
  `
  await sql`
    INSERT INTO managed_config_list (tenant_id, config_key, entries)
    VALUES (${tenantId}, 'instructions', ${sql.json(["Be brief", "", { nested: [null, { deep: [] }] }])})
  `
  await sql`
    INSERT INTO security_config (
      tenant_id, enabled, secret_scanning, injection_detection, canary_tokens, allowlist,
      custom_patterns, term_masking, pci_protection, pii_protection, shadow_ai_discovery, allow_open_telemetry_export,
      allow_observability_content_access, redact_tool_output_secrets, store_trace_spans, allow_operational_log_export,
      siem_export_enabled, siem_export_webhook_url, siem_export_interval_minutes
    ) VALUES (
      ${tenantId}, false,
      ${sql.json({ enabled: true, action: "block" })},
      ${sql.json({ enabled: false, action: "warn", sensitivity: "high" })},
      ${sql.json({ enabled: true })},
      ${sql.json(["allowed-token"])},
      ${sql.json([{ name: "ticket", regex: "TCK-[0-9]+", action: "block" }])},
      ${sql.json({ enabled: true, terms: [{ id: "6d1e9a2c-3b4f-4a5d-8e6f-7a8b9c0d1e2f", term: "Falcon", replacement: "[MASKED]", caseSensitive: false }] })},
      ${sql.json({ enabled: true, action: "redact", validateLuhn: false })},
      ${sql.json({ enabled: false, action: "audit" })},
      ${sql.json({ enabled: true, scanIntervalMinutes: 30 })},
      true, true, false, false, true,
      true, ${SOURCE_WEBHOOK}, 120
    )
  `
  await sql`
    INSERT INTO web_search_policy (tenant_id, mode, blocked_domains, blocked_categories, allowed_domains, enabled, enforcement, record_search_terms, allow_local_services)
    VALUES (${tenantId}, 'allowlist', ${sql.json(["example.com", "ads.example.org"])}, ${sql.json([])}, ${sql.json(["docs.rs"])}, false, 'observe', true, false)
  `
  await sql`
    INSERT INTO advisor_config (tenant_id, enabled, sensitivity, check_categories, safe_command_categories, model, max_tokens, high_risk_tools)
    VALUES (${tenantId}, false, 'strict', ${sql.json(["destructive"])}, ${sql.json([])}, NULL, 321, ${sql.json([])})
  `
  await sql`
    INSERT INTO memory_config (
      tenant_id, auto_compaction, output_pruning, compaction_threshold_percent, local_session_retention_days,
      gateway_session_retention_days, personalisation_enabled, max_memories_per_user, memory_retention_days, auto_extract_memories
    ) VALUES (${tenantId}, false, false, 70, 14, NULL, true, 42, 9, false)
  `
  await asTenant(sql, tenantId, async (tx) => {
    await tx`
      INSERT INTO memory_policy (tenant_id, enabled, retention_days, max_facts_per_workspace, disallowed_halls, digest_tokens)
      VALUES (${tenantId}, true, 30, 500, ${tx.json(["personal", "secrets"])}, 300)
    `
    await tx`
      INSERT INTO language_policy (tenant_id, language, spelling, formality, forbidden_characters, forbidden_phrases, style_guide, enabled)
      VALUES (${tenantId}, 'en-AU', 'au', 'formal', ${tx.json(["—", "★"])}, ${tx.json([])}, ${"Short sentences.\nActive voice."}, true)
    `
    const content = `# Team rules ${suffix}\n\nUse tabs.`
    await tx`
      INSERT INTO agents_md_template (tenant_id, name, description, content, content_sha256, is_default)
      VALUES (${tenantId}, ${`team${suffix}`}, 'Team', ${content}, ${createHash("sha256").update(content).digest("hex")}, true)
    `
  })
}

async function snapshot(sql: ScratchDatabase["sql"], tenantId: string): Promise<Record<string, Row[]>> {
  const result: Record<string, Row[]> = {}
  for (const { table, order } of TABLES) {
    const rows = await sql.begin(async (tx) => {
      await tx`SELECT set_config('app.tenant_id', ${tenantId}, true)`
      return tx.unsafe(`SELECT * FROM "${table}" WHERE tenant_id = $1 ORDER BY "${order}"`, [tenantId])
    })
    const skip = new Set([...META, ...(NOT_CARRIED[table] ?? [])])
    if (table === "agents_md_template") skip.add("content_sha256")
    result[table] = rows.map((row) => Object.fromEntries(Object.entries(row).filter(([key]) => !skip.has(key))))
  }
  return result
}

async function rawSnapshot(sql: ScratchDatabase["sql"], tenantId: string): Promise<Record<string, Row[]>> {
  const result: Record<string, Row[]> = {}
  for (const { table, order } of TABLES) {
    result[table] = await sql.begin(async (tx) => {
      await tx`SELECT set_config('app.tenant_id', ${tenantId}, true)`
      return tx.unsafe(`SELECT * FROM "${table}" WHERE tenant_id = $1 ORDER BY "${order}"`, [tenantId])
    })
  }
  return result
}

describe.skipIf(!available)("config pack export and import against real PostgreSQL", () => {
  beforeAll(async () => {
    scratch = await createScratchDatabase(scratchDatabaseName("config_pack"), () => true)
    await scratch.migrate()
    const sql = scratch.sql
    const [database] = await sql`SELECT current_database() AS name`
    expect(String(database?.name)).toStartWith("admin_console_test_config_pack_")
    await sql.unsafe(`CREATE ROLE "${APP_ROLE}" LOGIN PASSWORD '${APP_PASSWORD}' NOSUPERUSER NOBYPASSRLS`)
    await sql.unsafe(`GRANT USAGE ON SCHEMA public TO "${APP_ROLE}"`)
    await sql.unsafe(`
      DO $own$
      DECLARE item record;
      BEGIN
        FOR item IN SELECT tablename FROM pg_tables WHERE schemaname = 'public' LOOP
          EXECUTE format('ALTER TABLE public.%I OWNER TO %I', item.tablename, '${APP_ROLE}');
        END LOOP;
        FOR item IN SELECT sequencename FROM pg_sequences WHERE schemaname = 'public' LOOP
          EXECUTE format('ALTER SEQUENCE public.%I OWNER TO %I', item.sequencename, '${APP_ROLE}');
        END LOOP;
      END
      $own$
    `)
    await seedTenant(sql, SOURCE, "source")
    await seedTenant(sql, TARGET, "target")
    await seedTenant(sql, FOREIGN, "foreign")
    await seedSource(sql, SOURCE, "")
    await seedSource(sql, FOREIGN, "-foreign")
    process.env.DATABASE_URL = appUrl(scratch.url)
  }, MIGRATION_CHAIN_TIMEOUT_MS)

  afterAll(async () => {
    if (!scratch) return
    const url = new URL(scratch.url)
    process.env.DATABASE_URL = ORIGINAL_DATABASE_URL
    await scratch.drop()
    url.pathname = "/postgres"
    const { default: connect } = await import("postgres")
    const admin = connect(url.toString(), { max: 1, onnotice: () => {} })
    try {
      await admin.unsafe(`DROP ROLE IF EXISTS "${APP_ROLE}"`)
    } finally {
      await admin.end()
    }
  }, 60_000)

  test("the app connects as a table owner that row-level security applies to", async () => {
    const { db } = await import("#db")
    const { sql } = await import("drizzle-orm")
    const [role] = Array.from(
      await db().execute(sql`SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`),
    )
    expect(role).toEqual({ rolsuper: false, rolbypassrls: false })
    const unscoped = Array.from(await db().execute(sql`SELECT 1 FROM memory_policy`))
    expect(unscoped).toHaveLength(0)
  })

  test("pack tables use jsonb, never json, for structured columns", async () => {
    const rows = await scratch!.sql`
      SELECT table_name, column_name, data_type FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name IN ${scratch!.sql(TABLES.map(({ table }) => table))}
        AND data_type IN ('json', 'jsonb')
    `
    expect(rows.length).toBeGreaterThan(0)
    expect(rows.filter((row) => row.data_type === "json")).toEqual([])
  })

  test("export then skip import into a fresh tenant reproduces every source row", async () => {
    const { applyPack, assemblePack } = await import("./config-pack")
    const foreignBefore = await rawSnapshot(scratch!.sql, FOREIGN)
    const yaml = await assemblePack(SOURCE, [...ALL_SECTIONS], { name: "pg", description: "", exportedBy: "test" })
    const results = await applyPack(TARGET, yaml, [...ALL_SECTIONS], "skip")
    for (const section of ALL_SECTIONS) expect(results[section]?.errors ?? []).toEqual([])
    expect(await snapshot(scratch!.sql, TARGET)).toEqual(await snapshot(scratch!.sql, SOURCE))
    expect(await rawSnapshot(scratch!.sql, FOREIGN)).toEqual(foreignBefore)
  })

  test("the SIEM webhook URL never leaves the source tenant", async () => {
    const { applyPack, assemblePack } = await import("./config-pack")
    const yaml = await assemblePack(SOURCE, [...ALL_SECTIONS], { name: "pg", description: "", exportedBy: "test" })
    expect(yaml).not.toContain("siemExportWebhookUrl")
    expect(yaml).not.toContain("hec-secret-value")
    await applyPack(TARGET, yaml, ["securityConfig"], "overwrite")
    const [target] = await scratch!.sql`
      SELECT siem_export_enabled, siem_export_webhook_url, siem_export_interval_minutes
      FROM security_config WHERE tenant_id = ${TARGET}
    `
    expect(target).toEqual({
      siem_export_enabled: true,
      siem_export_webhook_url: null,
      siem_export_interval_minutes: 120,
    })
  })

  test("a second skip import keeps the rows and changes nothing", async () => {
    const { applyPack, assemblePack } = await import("./config-pack")
    const yaml = await assemblePack(SOURCE, [...ALL_SECTIONS], { name: "pg", description: "", exportedBy: "test" })
    const results = await applyPack(TARGET, yaml, [...ALL_SECTIONS], "skip")
    expect(results.personas).toMatchObject({ created: 0, skipped: 2, errors: [] })
    expect(results.skills).toMatchObject({ created: 0, skipped: 2, errors: [] })
    for (const section of SETTINGS_SECTIONS) {
      expect(results[section]).toMatchObject({ created: 0, updated: 0, skipped: 1, errors: [] })
    }
    expect(await snapshot(scratch!.sql, TARGET)).toEqual(await snapshot(scratch!.sql, SOURCE))
  })

  test("concurrent skip imports create the memory and language policies once and keep them for the rest", async () => {
    const { applyPack, assemblePack } = await import("./config-pack")
    const fresh = randomUUID()
    await seedTenant(scratch!.sql, fresh, "race")
    const sections = ["memoryPolicy", "languagePolicy"] as const
    const yaml = await assemblePack(SOURCE, [...sections], { name: "pg", description: "", exportedBy: "test" })
    const results = await Promise.all(Array.from({ length: 6 }, () => applyPack(fresh, yaml, [...sections], "skip")))
    for (const section of sections) {
      expect(results.flatMap((result) => result[section]?.errors ?? [])).toEqual([])
      expect(results.filter((result) => result[section]?.created === 1)).toHaveLength(1)
      expect(results.filter((result) => result[section]?.skipped === 1)).toHaveLength(5)
    }
  })

  test("overwrite import reproduces every source row and leaves the foreign tenant untouched", async () => {
    const { applyPack, assemblePack } = await import("./config-pack")
    const foreignBefore = await rawSnapshot(scratch!.sql, FOREIGN)
    const yaml = await assemblePack(SOURCE, [...ALL_SECTIONS], { name: "pg", description: "", exportedBy: "test" })
    const results = await applyPack(TARGET, yaml, [...ALL_SECTIONS], "overwrite")
    for (const section of ALL_SECTIONS) expect(results[section]?.errors ?? []).toEqual([])
    expect(await snapshot(scratch!.sql, TARGET)).toEqual(await snapshot(scratch!.sql, SOURCE))
    expect(await rawSnapshot(scratch!.sql, FOREIGN)).toEqual(foreignBefore)
  })

  test("skill names that differ only by case never reach the lower-name index", async () => {
    const { applyPack } = await import("./config-pack")
    const pack = (names: string[]) =>
      [
        "version: 1",
        "meta:",
        "  name: case",
        "skills:",
        ...names.flatMap((name) => [`  - name: ${name}`, "    description: D", "    content: C"]),
        "",
      ].join("\n")
    const both = await applyPack(TARGET, pack(["Foo", "foo"]), ["skills"], "overwrite")
    expect(both.skills).toEqual({
      created: 1,
      updated: 0,
      skipped: 0,
      errors: ["foo: another item in this pack has the same name ignoring case"],
    })
    const skipped = await applyPack(TARGET, pack(["FOO", "bar"]), ["skills"], "skip")
    expect(skipped.skills).toEqual({ created: 1, updated: 0, skipped: 1, errors: [] })
    const names = await scratch!.sql`SELECT name FROM managed_skill WHERE tenant_id = ${TARGET} ORDER BY name`
    expect(names.map((row) => String(row.name)).sort()).toEqual(["Foo", "bar"])
  })
})
