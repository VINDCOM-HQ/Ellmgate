import { afterAll, describe, expect, test } from "bun:test"
import { testAuditSigningKeyEnc } from "#lib/server/audit-signing-keys.test-support.ts"
import { randomBytes } from "node:crypto"
import { existsSync, readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import postgres from "postgres"
import { SCRATCH_TEARDOWN_TIMEOUT_MS } from "./pg-test-timeouts.test-fixture"

const SCRATCH_DB = `admin_console_test_migidem_${randomBytes(6).toString("hex")}`

function baseDatabaseUrl(): URL | undefined {
  try {
    return new URL(process.env.DATABASE_URL ?? "")
  } catch {
    return undefined
  }
}

function isDedicatedTestDatabase(): boolean {
  const parsed = baseDatabaseUrl()
  if (!parsed) return false
  return /test/i.test(parsed.pathname.replace(/^\//, ""))
}

function maintenanceUrl(): string {
  const parsed = baseDatabaseUrl()
  if (!parsed) throw new Error("DATABASE_URL is not configured")
  parsed.pathname = "/postgres"
  return parsed.toString()
}

function scratchUrl(): string {
  const parsed = baseDatabaseUrl()
  if (!parsed) throw new Error("DATABASE_URL is not configured")
  parsed.pathname = `/${SCRATCH_DB}`
  return parsed.toString()
}

async function serverReachable(): Promise<boolean> {
  try {
    const admin = postgres(maintenanceUrl(), { max: 1 })
    try {
      await admin`SELECT 1`
      return true
    } finally {
      await admin.end()
    }
  } catch {
    return false
  }
}

const migrationsDirPresent = existsSync(join(process.cwd(), "migrations"))
const available = isDedicatedTestDatabase() && migrationsDirPresent && (await serverReachable())

if (!available) {
  console.warn(
    "[auto-migrate.idempotency] skipped — needs a reachable Postgres, a DATABASE_URL naming a 'test' database, and cwd = packages/admin-console",
  )
}

const TENANT_POLICY_REVISION_TRIGGER_SUFFIX = "_bump_tenant_policy_revision"

function migrationSources(): string[] {
  const dir = join(process.cwd(), "migrations")
  return readdirSync(dir)
    .filter((name) => name.endsWith(".sql"))
    .sort()
    .map((name) => readFileSync(join(dir, name), "utf8"))
}

function literalTriggerNames(source: string, verb: "CREATE" | "DROP"): string[] {
  const pattern =
    verb === "CREATE"
      ? /CREATE\s+(?:OR\s+REPLACE\s+)?(?:CONSTRAINT\s+)?TRIGGER\s+"?(\w+_bump_tenant_policy_revision)"?/gi
      : /DROP\s+TRIGGER\s+(?:IF\s+EXISTS\s+)?"?(\w+_bump_tenant_policy_revision)"?/gi
  return [...source.matchAll(pattern)].map((match) => match[1] as string)
}

function loopGeneratedTriggerNames(source: string): string[] {
  if (!source.includes(`target_table || '${TENANT_POLICY_REVISION_TRIGGER_SUFFIX}'`)) return []
  const tableArray = /policy_bearing_tables\s+CONSTANT\s+text\[\]\s*:=\s*ARRAY\[([^\]]*)\]/i.exec(source)
  if (!tableArray) throw new Error("tenant policy revision trigger loop found without a policy_bearing_tables array")
  return [...(tableArray[1] as string).matchAll(/'(\w+)'/g)].map(
    (match) => `${match[1]}${TENANT_POLICY_REVISION_TRIGGER_SUFFIX}`,
  )
}

function expectedTenantPolicyRevisionTriggers(): string[] {
  const expected = migrationSources().reduce((names, source) => {
    const created = [...loopGeneratedTriggerNames(source), ...literalTriggerNames(source, "CREATE")]
    const dropped = new Set(literalTriggerNames(source, "DROP"))
    return new Set([...names].filter((name) => !dropped.has(name)).concat(created))
  }, new Set<string>())
  return [...expected].sort()
}

const KNOWN_UNGUARDED_TRIGGER_RECREATION = new Set<string>()

function stableTriggerIdentity(rows: unknown[]): unknown[] {
  return rows.map((row) => {
    const trigger = row as { tgname: string; object_id: string }
    if (!KNOWN_UNGUARDED_TRIGGER_RECREATION.has(trigger.tgname)) return trigger
    return { ...trigger, object_id: "excluded:0055-unguarded-recreation" }
  })
}

type Fingerprint = {
  columns: unknown[]
  indexes: unknown[]
  constraints: unknown[]
  triggers: unknown[]
  routines: unknown[]
  tableContent: unknown[]
  trackedMigrations: string[]
  tenantPolicyRevisions: unknown[]
}

const RUNTIME_LOG_TABLES: Readonly<Record<string, string>> = {
  application_log:
    "runtime log sink: server-logger persists every boot's own auto-migrate status lines through an asynchronous TelemetryBuffer, so each boot appends rows at a nondeterministic flush time; no migration writes to it",
}

const RUNTIME_LOG_TABLE_NAMES = Object.keys(RUNTIME_LOG_TABLES)

function migrationWritesTo(table: string): boolean {
  const dml = new RegExp(String.raw`(?:INSERT\s+INTO|UPDATE|DELETE\s+FROM)\s+(?:public\.)?"?${table}"?(?![\w])`, "i")
  return migrationSources().some((source) => dml.test(source))
}

const TABLE_CONTENT_QUERY = `
  SELECT c.relname AS table_name,
         (xpath(
            '/row/h/text()',
            query_to_xml(
              format(
                'SELECT coalesce(md5(string_agg(r.rh, '''' ORDER BY r.rh)), ''empty'') AS h FROM (SELECT md5(t.*::text) AS rh FROM public.%I t) r',
                c.relname
              ),
              false, true, ''
            )
          ))[1]::text AS content_hash
  FROM pg_class c
  JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public' AND c.relkind = 'r'
    AND c.relname NOT IN (${RUNTIME_LOG_TABLE_NAMES.map((name) => `'${name}'`).join(", ")})
  ORDER BY c.relname
`

async function fingerprint(sql: postgres.Sql): Promise<Fingerprint> {
  const columns = await sql`
    SELECT table_name, column_name, data_type, column_default, is_nullable
    FROM information_schema.columns
    WHERE table_schema = 'public'
    ORDER BY table_name, column_name
  `
  const indexes = await sql`
    SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = 'public' ORDER BY indexname
  `
  const constraints = await sql`
    SELECT conrelid::regclass::text AS rel, conname, pg_get_constraintdef(oid) AS def
    FROM pg_constraint
    WHERE connamespace = 'public'::regnamespace
    ORDER BY rel, conname
  `
  const triggers = await sql`
    SELECT c.relname AS rel, t.tgname, t.oid::text AS object_id, pg_get_triggerdef(t.oid) AS def
    FROM pg_trigger t
    JOIN pg_class c ON c.oid = t.tgrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND NOT t.tgisinternal
    ORDER BY rel, tgname
  `
  const routines = await sql`
    SELECT p.proname, p.oid::text AS object_id, pg_get_functiondef(p.oid) AS def
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.prokind IN ('f', 'p')
    ORDER BY p.proname, def
  `
  const tableContent = await sql.unsafe(TABLE_CONTENT_QUERY)
  const trackedRows = await sql`SELECT name FROM "__migrations" ORDER BY name`
  const tenantPolicyRevisions = await sql`SELECT id, policy_revision FROM "tenant" ORDER BY id`

  return {
    tenantPolicyRevisions: [...tenantPolicyRevisions],
    columns: [...columns],
    indexes: [...indexes],
    constraints: [...constraints],
    triggers: stableTriggerIdentity([...triggers]),
    routines: [...routines],
    tableContent: [...tableContent],
    trackedMigrations: trackedRows.map((r) => r.name as string),
  }
}

const SEED_TENANT_ID = "5a11c0de-0000-4000-8000-000000000901"
const SEED_USER_ID = "5a11c0de-0000-4000-8000-000000000902"
const SEED_ROLE_ID = "5a11c0de-0000-4000-8000-000000000903"
const SEED_KEY_ID = "5a11c0de-0000-4000-8000-000000000904"

async function seedPolicyBearingRows(): Promise<void> {
  const { db } = await import("#db")
  const {
    tenantTable,
    userTable,
    roleTable,
    roleSubjectAssignmentTable,
    policyTable,
    toolPermissionTable,
    mcpServerTable,
    integrationAccessKeyTable,
    gatewayMcpToolAllowlistTable,
  } = await import("#schema")

  await db()
    .insert(tenantTable)
    .values({
      id: SEED_TENANT_ID,
      name: "Migration Idempotency Tenant",
      slug: "migration-idempotency-tenant",
      entraDirectoryId: SEED_TENANT_ID,
      idpDirectoryId: SEED_TENANT_ID,
      auditSigningKeyEnc: await testAuditSigningKeyEnc(),
    })
  await db().insert(userTable).values({
    id: SEED_USER_ID,
    tenantId: SEED_TENANT_ID,
    entraObjectId: SEED_USER_ID,
    idpUserId: "local:migration-idempotency@ellmgate.invalid",
    email: "migration-idempotency@ellmgate.invalid",
    displayName: "Migration Idempotency",
    authSource: "local",
  })
  await db()
    .insert(roleTable)
    .values({ id: SEED_ROLE_ID, tenantId: SEED_TENANT_ID, name: "migration-idempotency-role" })
  await db().insert(roleSubjectAssignmentTable).values({
    tenantId: SEED_TENANT_ID,
    roleId: SEED_ROLE_ID,
    subjectId: "local:migration-idempotency@ellmgate.invalid",
    source: "manual",
    assignedBy: "migration-idempotency-test",
    reason: "seeded so a second boot has policy-bearing rows to leave unchanged",
  })
  await db()
    .insert(policyTable)
    .values({
      tenantId: SEED_TENANT_ID,
      name: "migration-idempotency-policy",
      type: "tool",
      rules: [{ permission: "shell", pattern: "rm -rf *", action: "deny" }],
    })
  await db().insert(toolPermissionTable).values({
    tenantId: SEED_TENANT_ID,
    roleId: SEED_ROLE_ID,
    toolId: "bash",
    action: "deny",
  })
  await db().insert(mcpServerTable).values({
    tenantId: SEED_TENANT_ID,
    name: "migration-idempotency-mcp",
    type: "remote",
    url: "https://mcp.migration-idempotency.invalid",
  })
  await db().insert(integrationAccessKeyTable).values({
    id: SEED_KEY_ID,
    tenantId: SEED_TENANT_ID,
    actingUserId: SEED_USER_ID,
    tokenHash: "migration-idempotency-token-hash",
    label: "Migration Idempotency Key",
    createdBy: SEED_USER_ID,
  })
  await db().insert(gatewayMcpToolAllowlistTable).values({
    tenantId: SEED_TENANT_ID,
    integrationAccessKeyId: SEED_KEY_ID,
    capabilityKind: "mcp_tool",
    capabilityNameNormalised: "github__create_issue",
  })
}

const LEGACY_TENANTS = {
  withInstructions: "5a11c0de-0000-4000-8000-000000000a01",
  withoutInstructions: "5a11c0de-0000-4000-8000-000000000a02",
  matchingInstructions: "5a11c0de-0000-4000-8000-000000000a03",
  blank: "5a11c0de-0000-4000-8000-000000000a04",
} as const

const SEEDED_INSTRUCTIONS = {
  [LEGACY_TENANTS.withInstructions]: ["Be kind."],
  [LEGACY_TENANTS.matchingInstructions]: ["Already here."],
}

const RETIRED_MEMORY_COLUMNS = [
  "custom_system_prompt",
  "pre_compact_hook",
  "session_end_hook",
  "session_start_hook",
  "session_memory_enabled",
  "session_memory_save_path",
  "max_session_memory_files",
  "project_memory_enabled",
  "user_memory_enabled",
  "instruction_file_policy",
]

async function runMigrationFile(sql: postgres.Sql, relativePath: string): Promise<void> {
  const source = readFileSync(join(process.cwd(), "migrations", relativePath), "utf8")
  for (const statement of source.split("--> statement-breakpoint").map((part) => part.trim())) {
    if (statement.length > 0) await sql.unsafe(statement)
  }
}

async function violationOf(run: () => PromiseLike<unknown>): Promise<string> {
  try {
    await run()
    return "no violation"
  } catch (error) {
    return error instanceof Error ? error.message : String(error)
  }
}

async function memoryColumns(sql: postgres.Sql): Promise<string[]> {
  const rows = await sql`
    SELECT column_name FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'memory_config'
  `
  return rows.map((row) => row.column_name as string)
}

async function trackedNames(sql: postgres.Sql): Promise<string[]> {
  const rows = await sql`SELECT name FROM "__migrations" ORDER BY name`
  return rows.map((row) => row.name as string)
}

async function instructionsByTenant(sql: postgres.Sql): Promise<Record<string, unknown>> {
  const tenantIds = Object.values(LEGACY_TENANTS)
  const rows = await sql`
    SELECT tenant_id::text AS tenant_id, entries FROM "managed_config_list"
    WHERE config_key = 'instructions' AND tenant_id::text = ANY(${tenantIds})
    ORDER BY tenant_id
  `
  return Object.fromEntries(rows.map((row) => [row.tenant_id as string, row.entries]))
}

async function seedLegacyPrompts(sql: postgres.Sql): Promise<void> {
  for (const [label, id] of Object.entries(LEGACY_TENANTS)) {
    await sql`
      INSERT INTO "tenant" ("id", "name", "slug", "entra_directory_id", "idp_directory_id", "audit_signing_key_enc")
      VALUES (${id}, ${`Prompt ${label}`}, ${`prompt-${label.toLowerCase()}`}, ${id}, ${id}, ${await testAuditSigningKeyEnc()})
    `
  }
  const prompts: Array<[string, string]> = [
    [LEGACY_TENANTS.withInstructions, "  Keep answers short.  "],
    [LEGACY_TENANTS.withoutInstructions, "Use metric units."],
    [LEGACY_TENANTS.matchingInstructions, "Already here."],
    [LEGACY_TENANTS.blank, "   "],
  ]
  for (const [tenantId, prompt] of prompts) {
    await sql`
      INSERT INTO "memory_config" ("tenant_id", "custom_system_prompt", "pre_compact_hook", "instruction_file_policy")
      VALUES (${tenantId}, ${prompt}, 'echo hook', 'deny')
    `
  }
  await sql`
    INSERT INTO "managed_config_list" ("tenant_id", "config_key", "entries")
    VALUES
      (${LEGACY_TENANTS.withInstructions}, 'instructions', ${sql.json(["Be kind."])}),
      (${LEGACY_TENANTS.matchingInstructions}, 'instructions', ${sql.json(["Already here."])})
  `
}

async function dropScratchDatabase(): Promise<void> {
  const admin = postgres(maintenanceUrl(), { max: 1 })
  try {
    await admin.unsafe(`DROP DATABASE IF EXISTS "${SCRATCH_DB}" WITH (FORCE)`)
  } finally {
    await admin.end()
  }
}

describe.skipIf(!migrationsDirPresent)("auto-migrate — tenant policy revision trigger derivation", () => {
  test("derives_every_tenant_policy_revision_trigger_from_the_migration_files", () => {
    const expected = expectedTenantPolicyRevisionTriggers()
    expect(expected).toContain("policy_bump_tenant_policy_revision")
    expect(expected).toContain("gateway_mcp_tool_allowlist_bump_tenant_policy_revision")
    expect(expected).toContain("mcp_tool_bump_tenant_policy_revision")
    expect(expected).toContain("mcp_tool_grant_bump_tenant_policy_revision")
    expect(expected).toContain("declarative_plugin_bump_tenant_policy_revision")
    expect(expected.every((name) => name.endsWith(TENANT_POLICY_REVISION_TRIGGER_SUFFIX))).toBe(true)
  })
})

describe.skipIf(!available)("auto-migrate — boot idempotency (real Postgres)", () => {
  afterAll(async () => {
    if (!available) return
    await dropScratchDatabase()
  }, SCRATCH_TEARDOWN_TIMEOUT_MS)

  test("excludes from content hashing only runtime log tables that no migration writes", () => {
    for (const [table, reason] of Object.entries(RUNTIME_LOG_TABLES)) {
      expect(reason.length).toBeGreaterThan(40)
      expect(migrationWritesTo(table)).toBe(false)
    }
    expect(migrationWritesTo("tenant")).toBe(true)
  })

  test("a_second_boot_applies_nothing_and_leaves_the_schema_and_data_identical", async () => {
    const admin = postgres(maintenanceUrl(), { max: 1 })
    try {
      await admin.unsafe(`DROP DATABASE IF EXISTS "${SCRATCH_DB}" WITH (FORCE)`)
      await admin.unsafe(`CREATE DATABASE "${SCRATCH_DB}"`)
    } finally {
      await admin.end()
    }

    const { initDbForScripts } = await import("#db")
    initDbForScripts(scratchUrl())

    const { runAutoMigrations } = await import("./auto-migrate")

    await runAutoMigrations()
    await seedPolicyBearingRows()
    await runAutoMigrations()

    const inspector = postgres(scratchUrl(), { max: 1 })
    try {
      const settled = await fingerprint(inspector)

      expect(settled.trackedMigrations.length).toBeGreaterThan(100)
      expect(settled.trackedMigrations).toContain("0157_tenant_policy_revision")
      expect(settled.trackedMigrations).toContain("0160_mcp_server_stdio_decommission")
      expect(settled.trackedMigrations).toContain("0166_mcp_legacy_allowlist_import")
      expect(settled.columns.length).toBeGreaterThan(100)
      expect(
        settled.tableContent.filter((t) => (t as { content_hash: string }).content_hash !== "empty").length,
      ).toBeGreaterThan(8)
      expect(
        settled.triggers
          .filter((t) => /_bump_tenant_policy_revision$/.test((t as { tgname: string }).tgname))
          .map((t) => (t as { tgname: string }).tgname)
          .sort(),
      ).toEqual(expectedTenantPolicyRevisionTriggers())

      await runAutoMigrations()

      const afterAnotherBoot = await fingerprint(inspector)

      expect(afterAnotherBoot.trackedMigrations).toEqual(settled.trackedMigrations)
      expect(afterAnotherBoot.columns).toEqual(settled.columns)
      expect(afterAnotherBoot.indexes).toEqual(settled.indexes)
      expect(afterAnotherBoot.constraints).toEqual(settled.constraints)
      expect(afterAnotherBoot.triggers).toEqual(settled.triggers)
      expect(afterAnotherBoot.routines).toEqual(settled.routines)
      expect(afterAnotherBoot.tableContent).toEqual(settled.tableContent)
      expect(afterAnotherBoot.tenantPolicyRevisions).toEqual(settled.tenantPolicyRevisions)
    } finally {
      await inspector.end()
    }
  }, 600_000)

  test("retiring_memory_fields_drops_the_custom_system_prompt_without_touching_instructions", async () => {
    const { runAutoMigrations } = await import("./auto-migrate")
    const inspector = postgres(scratchUrl(), { max: 1 })
    try {
      await runMigrationFile(inspector, "rollback/0196_retire_memory_legacy_fields.down.sql")
      expect(await memoryColumns(inspector)).toContain("custom_system_prompt")
      expect(await trackedNames(inspector)).not.toContain("0196_retire_memory_legacy_fields")

      await seedLegacyPrompts(inspector)
      await runAutoMigrations()

      const expected = SEEDED_INSTRUCTIONS
      expect(await instructionsByTenant(inspector)).toEqual(expected)
      for (const retired of RETIRED_MEMORY_COLUMNS) expect(await memoryColumns(inspector)).not.toContain(retired)
      expect(await trackedNames(inspector)).toEqual(
        expect.arrayContaining(["0195_context_governance", "0196_retire_memory_legacy_fields"]),
      )

      const settled = await fingerprint(inspector)
      await runAutoMigrations()
      const rebooted = await fingerprint(inspector)
      expect(rebooted.columns).toEqual(settled.columns)
      expect(rebooted.constraints).toEqual(settled.constraints)
      expect(rebooted.tableContent).toEqual(settled.tableContent)
      expect(await instructionsByTenant(inspector)).toEqual(expected)

      await runMigrationFile(inspector, "rollback/0196_retire_memory_legacy_fields.down.sql")
      await runMigrationFile(inspector, "rollback/0195_context_governance.down.sql")
      expect(await memoryColumns(inspector)).not.toContain("compaction_threshold_percent")
      expect(await memoryColumns(inspector)).toContain("instruction_file_policy")
      await runAutoMigrations()
      expect(await instructionsByTenant(inspector)).toEqual(expected)
      expect(await memoryColumns(inspector)).toContain("compaction_threshold_percent")
      expect(await memoryColumns(inspector)).not.toContain("instruction_file_policy")

      expect(
        await violationOf(
          () =>
            inspector`UPDATE "memory_config" SET "compaction_threshold_percent" = 40 WHERE "tenant_id" = ${LEGACY_TENANTS.withInstructions}`,
        ),
      ).toContain("memory_config_context_policy_check")
      expect(
        await violationOf(
          () =>
            inspector`UPDATE "memory_config" SET "compaction_model_provider" = 'anthropic' WHERE "tenant_id" = ${LEGACY_TENANTS.withInstructions}`,
        ),
      ).toContain("memory_config_context_policy_check")
    } finally {
      await inspector.end()
    }
  }, 600_000)
})
