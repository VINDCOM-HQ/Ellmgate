import { afterAll, describe, expect, test } from "bun:test"
import { randomBytes, randomUUID } from "node:crypto"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import postgres from "postgres"
import { parseMigrationStatements } from "../../scripts/run-migrations"

const repoRoot = join(import.meta.dir, "../../../..")
const migrationsDir = join(repoRoot, "packages/admin-console/migrations")
const rlsFunctionMigration = join(migrationsDir, "0175_mcp_tenant_isolation_rls.sql")
const policyRevisionMigration = join(migrationsDir, "0157_tenant_policy_revision.sql")
const agentsMdMigration = join(migrationsDir, "0197_agents_md_templates.sql")
const agentsMdRollback = join(migrationsDir, "rollback/0197_agents_md_templates.down.sql")
const suffix = randomBytes(6).toString("hex")
const scratchDatabase = `admin_console_test_agents_md_${suffix}`
const appRole = `agents_md_rls_test_${suffix}`
const TABLES = ["agents_md_template", "agents_md_user_assignment", "agents_md_role_assignment"]
const SHA = "a".repeat(64)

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

const available = existsSync(agentsMdMigration) && (await serverReachable())

if (!available) {
  console.warn("[agents-md.postgres] skipped: needs reachable Postgres with a test DATABASE_URL")
}

async function applyMigration(sql: postgres.Sql, path: string): Promise<void> {
  for (const statement of parseMigrationStatements(readFileSync(path, "utf8"))) {
    await sql.unsafe(statement)
  }
}

function bumpFunctionSource(): string {
  const match = /CREATE OR REPLACE FUNCTION "ellmgate_bump_tenant_policy_revision"\(\)[\s\S]*?\$fn\$;/.exec(
    readFileSync(policyRevisionMigration, "utf8"),
  )
  if (!match) throw new Error("0157 no longer defines the policy revision bump function")
  return match[0]
}

async function rejection(run: () => Promise<unknown>): Promise<{ code?: string; constraint?: string }> {
  try {
    await run()
  } catch (error) {
    const { code, constraint_name } = error as { code?: string; constraint_name?: string }
    return { code, constraint: constraint_name }
  }
  return {}
}

async function asTenant<T>(sql: postgres.Sql, tenantId: string, run: (tx: postgres.TransactionSql) => Promise<T>) {
  return sql.begin(async (tx) => {
    await tx.unsafe(`SET LOCAL ROLE "${appRole}"`)
    await tx`SELECT set_config('app.tenant_id', ${tenantId}, true)`
    return run(tx)
  })
}

async function revision(sql: postgres.Sql, tenantId: string): Promise<number> {
  const [row] = await sql`SELECT policy_revision::int AS revision FROM tenant WHERE id = ${tenantId}`
  return Number(row?.revision)
}

async function catalogue(sql: postgres.Sql) {
  const constraints = await sql`
    SELECT conname, pg_get_constraintdef(oid) AS def FROM pg_constraint
    WHERE conrelid::regclass::text = ANY(${TABLES}) ORDER BY conname
  `
  const triggers = await sql`
    SELECT tgname, oid::text AS object_id FROM pg_trigger
    WHERE tgrelid::regclass::text = ANY(${TABLES}) AND NOT tgisinternal ORDER BY tgname
  `
  const policies =
    await sql`SELECT tablename, policyname FROM pg_policies WHERE tablename = ANY(${TABLES}) ORDER BY 1, 2`
  const indexes = await sql`SELECT indexname, indexdef FROM pg_indexes WHERE tablename = ANY(${TABLES}) ORDER BY 1`
  return {
    constraints: constraints.map((row) => ({ ...row })),
    triggers: triggers.map((row) => ({ ...row })),
    policies: policies.map((row) => ({ ...row })),
    indexes: indexes.map((row) => ({ ...row })),
  }
}

describe.skipIf(!available)("0197 AGENTS.md templates: real PostgreSQL", () => {
  afterAll(async () => {
    const admin = postgres(databaseUrl("postgres"), { max: 1 })
    try {
      await admin.unsafe(`DROP DATABASE IF EXISTS "${scratchDatabase}" WITH (FORCE)`)
      await admin.unsafe(`DROP ROLE IF EXISTS "${appRole}"`)
    } finally {
      await admin.end()
    }
  }, 30_000)

  test("migrates idempotently, rolls back, enforces constraints, isolates tenants and bumps the revision", async () => {
    const admin = postgres(databaseUrl("postgres"), { max: 1 })
    try {
      await admin.unsafe(`CREATE DATABASE "${scratchDatabase}"`)
      await admin.unsafe(`CREATE ROLE "${appRole}" NOLOGIN NOSUPERUSER NOBYPASSRLS`)
    } finally {
      await admin.end()
    }

    const sql = postgres(databaseUrl(scratchDatabase), { max: 1, onnotice: () => {} })
    try {
      await sql`CREATE TABLE "tenant" ("id" uuid PRIMARY KEY, "policy_revision" bigint NOT NULL DEFAULT 0)`
      await sql`CREATE TABLE "user" ("id" uuid PRIMARY KEY, "tenant_id" uuid NOT NULL REFERENCES "tenant"("id") ON DELETE CASCADE)`
      await sql`CREATE TABLE "role" ("id" uuid PRIMARY KEY, "tenant_id" uuid NOT NULL REFERENCES "tenant"("id") ON DELETE CASCADE)`
      await sql`CREATE TABLE "__migrations" ("name" text PRIMARY KEY)`
      const [createRlsFunction] = parseMigrationStatements(readFileSync(rlsFunctionMigration, "utf8"))
      if (!createRlsFunction) throw new Error("0175 no longer starts with the tenant RLS function")
      await sql.unsafe(createRlsFunction)
      await sql.unsafe(bumpFunctionSource())

      await applyMigration(sql, agentsMdMigration)
      const first = await catalogue(sql)
      await applyMigration(sql, agentsMdMigration)
      expect(await catalogue(sql)).toEqual(first)
      expect(first.triggers.map((row) => row.tgname)).toEqual([
        "agents_md_role_assignment_bump_tenant_policy_revision",
        "agents_md_template_bump_tenant_policy_revision",
        "agents_md_user_assignment_bump_tenant_policy_revision",
      ])
      expect(first.policies.map((row) => row.policyname)).toEqual([
        "agents_md_role_assignment_tenant_isolation",
        "agents_md_template_tenant_isolation",
        "agents_md_user_assignment_tenant_isolation",
      ])
      expect(
        first.constraints.find((row) => row.conname === "agents_md_role_assignment_tenant_priority_uniq")?.def,
      ).toContain("DEFERRABLE INITIALLY DEFERRED")

      await sql`INSERT INTO "__migrations" ("name") VALUES ('0197_agents_md_templates')`
      await applyMigration(sql, agentsMdRollback)
      const [dropped] = await sql`SELECT count(*)::int AS tables FROM pg_class WHERE relname = ANY(${TABLES})`
      expect(dropped).toEqual({ tables: 0 })
      const [unrecorded] =
        await sql`SELECT count(*)::int AS rows FROM "__migrations" WHERE "name" = '0197_agents_md_templates'`
      expect(unrecorded).toEqual({ rows: 0 })

      await applyMigration(sql, agentsMdMigration)
      const reapplied = await catalogue(sql)
      expect(reapplied.constraints).toEqual(first.constraints)
      expect(reapplied.policies).toEqual(first.policies)
      expect(reapplied.indexes).toEqual(first.indexes)

      for (const table of TABLES) {
        const [rls] = await sql`SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname = ${table}`
        expect({ table, ...rls }).toEqual({ table, relrowsecurity: true, relforcerowsecurity: true })
        await sql.unsafe(`GRANT SELECT, INSERT, UPDATE, DELETE ON "${table}" TO "${appRole}"`)
      }
      await sql.unsafe(`GRANT SELECT, UPDATE ON "tenant" TO "${appRole}"`)

      const tenantA = randomUUID()
      const tenantB = randomUUID()
      const userA = randomUUID()
      const roleA1 = randomUUID()
      const roleA2 = randomUUID()
      const roleB = randomUUID()
      await sql`INSERT INTO tenant (id) VALUES (${tenantA}), (${tenantB})`
      await sql`INSERT INTO "user" (id, tenant_id) VALUES (${userA}, ${tenantA})`
      await sql`INSERT INTO role (id, tenant_id) VALUES (${roleA1}, ${tenantA}), (${roleA2}, ${tenantA}), (${roleB}, ${tenantB})`

      const insertTemplate = (tenantId: string, name: string, overrides: Record<string, unknown> = {}) =>
        sql`
          INSERT INTO agents_md_template ${sql({ tenant_id: tenantId, name, content: "# x", content_sha256: SHA, ...overrides })}
          RETURNING id
        `

      const revisionBefore = await revision(sql, tenantA)
      const [templateA] = await insertTemplate(tenantA, "Team", { is_default: true })
      const [templateB] = await insertTemplate(tenantB, "Team")
      expect(await revision(sql, tenantA)).toBe(revisionBefore + 1)
      if (!templateA || !templateB) throw new Error("templates were not created")

      const check = { code: "23514", constraint: "agents_md_template_values_check" }
      expect(await rejection(() => insertTemplate(tenantA, "Team"))).toEqual({
        code: "23505",
        constraint: "agents_md_template_tenant_name_uniq",
      })
      expect(await rejection(() => insertTemplate(tenantA, "Second default", { is_default: true }))).toEqual({
        code: "23505",
        constraint: "agents_md_template_one_default_idx",
      })
      expect(await rejection(() => insertTemplate(tenantA, "Empty", { content: "" }))).toEqual(check)
      expect(await rejection(() => insertTemplate(tenantA, "Big", { content: "a".repeat(65537) }))).toEqual(check)
      expect(await rejection(() => insertTemplate(tenantA, "Upper sha", { content_sha256: "A".repeat(64) }))).toEqual(
        check,
      )
      expect(await rejection(() => insertTemplate(tenantA, ""))).toEqual(check)
      expect((await insertTemplate(tenantA, "Max", { content: "é".repeat(32768) })).length).toBe(1)
      expect(
        await rejection(() => insertTemplate(tenantA, "Over by bytes", { content: `${"é".repeat(32768)}a` })),
      ).toEqual(check)

      expect(
        await rejection(
          () =>
            sql`INSERT INTO agents_md_user_assignment (tenant_id, template_id, user_id) VALUES (${tenantA}, ${templateB.id}, ${userA})`,
        ),
      ).toEqual({ code: "23503", constraint: "agents_md_user_assignment_template_fk" })
      expect(
        await rejection(
          () =>
            sql`INSERT INTO agents_md_role_assignment (tenant_id, template_id, role_id, priority) VALUES (${tenantA}, ${templateB.id}, ${roleA1}, 0)`,
        ),
      ).toEqual({ code: "23503", constraint: "agents_md_role_assignment_template_fk" })
      expect(
        await rejection(
          () =>
            sql`INSERT INTO agents_md_role_assignment (tenant_id, template_id, role_id, priority) VALUES (${tenantA}, ${templateA.id}, ${roleA1}, -1)`,
        ),
      ).toEqual({ code: "23514", constraint: "agents_md_role_assignment_priority_check" })

      const revisionBeforeAssign = await revision(sql, tenantA)
      await sql`INSERT INTO agents_md_user_assignment (tenant_id, template_id, user_id) VALUES (${tenantA}, ${templateA.id}, ${userA})`
      expect(await revision(sql, tenantA)).toBe(revisionBeforeAssign + 1)
      expect(
        await rejection(
          () =>
            sql`INSERT INTO agents_md_user_assignment (tenant_id, template_id, user_id) VALUES (${tenantA}, ${templateA.id}, ${userA})`,
        ),
      ).toEqual({ code: "23505", constraint: "agents_md_user_assignment_tenant_user_uniq" })

      await sql`
        INSERT INTO agents_md_role_assignment (tenant_id, template_id, role_id, priority)
        VALUES (${tenantA}, ${templateA.id}, ${roleA1}, 0), (${tenantA}, ${templateA.id}, ${roleA2}, 1)
      `
      expect(
        await rejection(() =>
          sql.begin(async (tx) => {
            await tx`UPDATE agents_md_role_assignment SET priority = 0 WHERE role_id = ${roleA2}`
          }),
        ),
      ).toEqual({ code: "23505", constraint: "agents_md_role_assignment_tenant_priority_uniq" })
      await sql.begin(async (tx) => {
        await tx`UPDATE agents_md_role_assignment SET priority = 1 WHERE role_id = ${roleA1}`
        await tx`UPDATE agents_md_role_assignment SET priority = 0 WHERE role_id = ${roleA2}`
      })
      const order =
        await sql`SELECT role_id::text AS role FROM agents_md_role_assignment WHERE tenant_id = ${tenantA} ORDER BY priority`
      expect(order.map((row) => row.role)).toEqual([roleA2, roleA1])

      const revisionBeforeDelete = await revision(sql, tenantA)
      await sql`DELETE FROM agents_md_role_assignment WHERE role_id = ${roleA2}`
      expect(await revision(sql, tenantA)).toBe(revisionBeforeDelete + 1)

      const seenByA = await asTenant(sql, tenantA, (tx) => tx`SELECT tenant_id::text AS tenant FROM agents_md_template`)
      expect(new Set(seenByA.map((row) => row.tenant))).toEqual(new Set([tenantA]))
      const seenByB = await asTenant(sql, tenantB, (tx) => tx`SELECT name FROM agents_md_template`)
      expect(seenByB.map((row) => row.name)).toEqual(["Team"])
      const assignmentsSeenByB = await asTenant(sql, tenantB, (tx) => tx`SELECT id FROM agents_md_user_assignment`)
      expect(assignmentsSeenByB.length).toBe(0)
      expect(
        await rejection(() =>
          asTenant(
            sql,
            tenantA,
            (tx) =>
              tx`INSERT INTO agents_md_template (tenant_id, name, content, content_sha256) VALUES (${tenantB}, 'Sneaky', '# x', ${SHA})`,
          ),
        ),
      ).toEqual({ code: "42501", constraint: undefined })
      const crossUpdate = await asTenant(
        sql,
        tenantA,
        (tx) => tx`UPDATE agents_md_template SET content = '# y' WHERE tenant_id = ${tenantB} RETURNING id`,
      )
      expect(crossUpdate.length).toBe(0)
      const unscoped = await sql.begin(async (tx) => {
        await tx.unsafe(`SET LOCAL ROLE "${appRole}"`)
        return tx`SELECT id FROM agents_md_template`
      })
      expect(unscoped.length).toBe(0)

      await sql`DELETE FROM agents_md_template WHERE id = ${templateA.id}`
      const [orphans] = await sql`
        SELECT (SELECT count(*)::int FROM agents_md_user_assignment WHERE tenant_id = ${tenantA})
             + (SELECT count(*)::int FROM agents_md_role_assignment WHERE tenant_id = ${tenantA}) AS rows
      `
      expect(orphans).toEqual({ rows: 0 })

      await sql`DELETE FROM tenant WHERE id = ${tenantB}`
      const [cascade] = await sql`SELECT count(*)::int AS rows FROM agents_md_template WHERE tenant_id = ${tenantB}`
      expect(cascade).toEqual({ rows: 0 })
    } finally {
      await sql.end()
    }
  }, 90_000)
})
