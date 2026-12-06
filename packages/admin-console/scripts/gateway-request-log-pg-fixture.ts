import { randomUUID } from "node:crypto"
import { testAuditSigningKeyEnc } from "#lib/server/audit-signing-keys.test-support.ts"
import { readFile } from "node:fs/promises"
import { parseMigrationStatements, resolveMigrationsDir, runMigrations, type Sql } from "./run-migrations"

const CHECK_VIOLATION = "23514"
const LOCAL_HOSTS = ["localhost", "127.0.0.1"]

export const FIXTURE_TENANT_ID = "b0000000-0000-4000-8000-0000000000f1"
export const FIXTURE_TENANT_SLUG = "gateway-request-log-pg-fixture"

export type RequestLogRow = {
  sourceSurface: string
  outcome: string
  errorClass: string
  errorCode: string | null
}

export type DeploymentTenant = { id: string; createdBySuite: boolean }

export function assertThrowawayDatabase(url: string): void {
  const parsed = new URL(url)
  const name = parsed.pathname.replace(/^\//, "")
  if (!(name.endsWith("_test") || name.startsWith("test_"))) {
    throw new Error("refusing to run: database name must end with '_test' or start with 'test_'")
  }
  if (!LOCAL_HOSTS.includes(parsed.hostname)) throw new Error("refusing to run: host must be local")
}

export async function applyFile(sql: Sql, path: string): Promise<void> {
  const content = await readFile(path, "utf-8")
  for (const statement of parseMigrationStatements(content)) {
    await sql.unsafe(statement)
  }
}

export async function boot(sql: Sql, appRoot: string) {
  return runMigrations(sql, {
    migrationsDir: resolveMigrationsDir(appRoot),
    ensurePgvector: false,
  })
}

export async function adoptDeploymentTenant(sql: Sql): Promise<DeploymentTenant> {
  const existing = await sql`SELECT id::text AS id FROM "tenant" WHERE "is_deployment_tenant" LIMIT 1`
  const current = existing[0] ? String(existing[0].id) : null
  if (current === FIXTURE_TENANT_ID) return { id: FIXTURE_TENANT_ID, createdBySuite: true }
  await sql`DELETE FROM "tenant" WHERE "id" = ${FIXTURE_TENANT_ID} AND NOT "is_deployment_tenant"`
  if (current) return { id: current, createdBySuite: false }
  await sql`
    INSERT INTO "tenant" ("id", "name", "slug", "entra_directory_id", "idp_directory_id", "is_deployment_tenant", "audit_signing_key_enc")
    VALUES (${FIXTURE_TENANT_ID}, ${FIXTURE_TENANT_SLUG}, ${FIXTURE_TENANT_SLUG}, ${FIXTURE_TENANT_ID}, ${FIXTURE_TENANT_ID}, true, ${await testAuditSigningKeyEnc()})
  `
  return { id: FIXTURE_TENANT_ID, createdBySuite: true }
}

export async function releaseDeploymentTenant(sql: Sql, tenant: DeploymentTenant, marker: string): Promise<void> {
  await deleteMarkedRows(sql, tenant.id, marker)
  if (tenant.createdBySuite) {
    await sql`DELETE FROM "tenant" WHERE "id" = ${tenant.id}`
  }
}

export async function insertRequestLogRow(
  sql: Sql,
  tenantId: string,
  marker: string,
  row: RequestLogRow,
): Promise<void> {
  const now = new Date()
  const expires = new Date(now.getTime() + 86_400_000)
  await sql`
    INSERT INTO "gateway_request_log" (
      "tenant_id", "request_id", "recorded_at", "provider", "model", "source_surface",
      "outcome", "error_class", "error_code", "latency_ms", "latency_ms_presence", "input_tokens_presence",
      "output_tokens_presence", "total_tokens_presence", "estimated_cost_presence", "retention_class",
      "retention_expires_at", "edition", "schema_version"
    ) VALUES (
      ${tenantId}, ${randomUUID()}, ${now}, 'unknown', ${marker}, ${row.sourceSurface},
      ${row.outcome}, ${row.errorClass}, ${row.errorCode}, 3, 'present', 'unavailable',
      'unavailable', 'unavailable', 'unavailable', 'ce_capped',
      ${expires}, 'community', '1'
    )
  `
}

export async function rejectedByCheck(
  sql: Sql,
  tenantId: string,
  marker: string,
  row: RequestLogRow,
): Promise<boolean> {
  try {
    await insertRequestLogRow(sql, tenantId, marker, row)
    return false
  } catch (error) {
    if ((error as { code?: string }).code === CHECK_VIOLATION) return true
    throw error
  }
}

export async function markedSurfaceCounts(sql: Sql, tenantId: string, marker: string): Promise<Record<string, number>> {
  const rows = await sql`
    SELECT "source_surface", count(*)::int AS n FROM "gateway_request_log"
    WHERE "tenant_id" = ${tenantId} AND "model" = ${marker}
    GROUP BY "source_surface" ORDER BY "source_surface"
  `
  return Object.fromEntries(rows.map((row) => [String(row.source_surface), Number(row.n)]))
}

export async function markedRowCount(sql: Sql, tenantId: string, marker: string): Promise<number> {
  const rows = await sql`
    SELECT count(*)::int AS n FROM "gateway_request_log" WHERE "tenant_id" = ${tenantId} AND "model" = ${marker}
  `
  return Number(rows[0]?.n ?? 0)
}

export async function deleteMarkedRows(sql: Sql, tenantId: string, marker: string): Promise<void> {
  await sql`DELETE FROM "gateway_request_log" WHERE "tenant_id" = ${tenantId} AND "model" = ${marker}`
}
