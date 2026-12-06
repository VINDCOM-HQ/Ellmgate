import { afterAll, beforeAll, describe, expect, it } from "bun:test"
import { credentialUrl } from "@vindcom/platform-core/testing/credential-fixtures"
import { testAuditSigningKeyEnc } from "#lib/server/audit-signing-keys.test-support.ts"
import { join } from "node:path"
import postgres from "postgres"
import {
  FIXTURE_TENANT_ID,
  adoptDeploymentTenant,
  assertThrowawayDatabase,
  boot,
  releaseDeploymentTenant,
} from "./gateway-request-log-pg-fixture"
import type { Sql } from "./run-migrations"
import { MIGRATION_CHAIN_TIMEOUT_MS } from "../src/lib/server/pg-test-timeouts.test-fixture"

const TEST_URL = process.env.GATEWAY_REQUEST_LOG_SURFACE_MIGRATION_TEST_DATABASE_URL?.trim()
const APP_ROOT = join(import.meta.dir, "..")
const MARKER = "pg-fixture-suite"

function databaseUrl(host: string, database: string): string {
  return credentialUrl({ scheme: "postgres", user: "u", password: "p", host, port: 5432, path: `/${database}` })
}

describe("assertThrowawayDatabase", () => {
  it("accepts only local databases named *_test or test_*", () => {
    for (const url of [databaseUrl("localhost", "console_migration_test"), databaseUrl("127.0.0.1", "test_console")]) {
      expect(() => assertThrowawayDatabase(url)).not.toThrow()
    }
  })

  it("refuses names that merely contain test, and remote hosts", () => {
    for (const url of [
      databaseUrl("localhost", "latest_admin"),
      databaseUrl("localhost", "contest"),
      databaseUrl("localhost", "testing_prod"),
      databaseUrl("localhost", "admin_console"),
      databaseUrl("db.example.com", "console_test"),
    ]) {
      expect(() => assertThrowawayDatabase(url)).toThrow()
    }
  })
})

describe.skipIf(!TEST_URL)("deployment tenant fixture (throwaway Postgres)", () => {
  let sql: Sql

  beforeAll(async () => {
    assertThrowawayDatabase(TEST_URL!)
    sql = postgres(TEST_URL!, { max: 1, onnotice: () => {} })
    await boot(sql, APP_ROOT)
  }, MIGRATION_CHAIN_TIMEOUT_MS)

  afterAll(async () => {
    await sql?.end()
  })

  it("reclaims its own tenant left behind by a crashed run instead of adopting it as pre-existing", async () => {
    const existing = await sql`SELECT id::text AS id FROM "tenant" WHERE "is_deployment_tenant"`
    if (existing.length > 0 && existing[0]!.id !== FIXTURE_TENANT_ID) return
    const leftover = await adoptDeploymentTenant(sql)
    expect(leftover).toEqual({ id: FIXTURE_TENANT_ID, createdBySuite: true })

    const reclaimed = await adoptDeploymentTenant(sql)
    expect(reclaimed).toEqual({ id: FIXTURE_TENANT_ID, createdBySuite: true })

    await releaseDeploymentTenant(sql, reclaimed, MARKER)
    const remaining = await sql`SELECT 1 FROM "tenant" WHERE "id" = ${FIXTURE_TENANT_ID}`
    expect(remaining.length).toBe(0)
  })

  it("adopts a real deployment tenant without claiming it and removes a stale unflagged fixture tenant", async () => {
    const real = "c0000000-0000-4000-8000-0000000000bb"
    const existing = await sql`SELECT id::text AS id FROM "tenant" WHERE "is_deployment_tenant"`
    if (existing.length > 0) return
    await sql`
      INSERT INTO "tenant" ("id", "name", "slug", "entra_directory_id", "idp_directory_id", "is_deployment_tenant", "audit_signing_key_enc")
      VALUES (${real}, 'real', 'real-deployment', ${real}, ${real}, true, ${await testAuditSigningKeyEnc()})
    `
    await sql`
      INSERT INTO "tenant" ("id", "name", "slug", "entra_directory_id", "idp_directory_id", "is_deployment_tenant", "audit_signing_key_enc")
      VALUES (${FIXTURE_TENANT_ID}, 'stale', 'stale-fixture', ${FIXTURE_TENANT_ID}, ${FIXTURE_TENANT_ID}, false, ${await testAuditSigningKeyEnc()})
    `
    const adopted = await adoptDeploymentTenant(sql)
    expect(adopted).toEqual({ id: real, createdBySuite: false })
    expect((await sql`SELECT 1 FROM "tenant" WHERE "id" = ${FIXTURE_TENANT_ID}`).length).toBe(0)

    await releaseDeploymentTenant(sql, adopted, MARKER)
    expect((await sql`SELECT 1 FROM "tenant" WHERE "id" = ${real}`).length).toBe(1)
    await sql`DELETE FROM "tenant" WHERE "id" = ${real}`
  })
})
