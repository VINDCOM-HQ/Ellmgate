import { afterAll, describe, expect, test } from "bun:test"
import { testAuditSigningKeyEnc } from "#lib/server/audit-signing-keys.test-support.ts"
import { randomBytes, randomUUID } from "node:crypto"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { sql } from "drizzle-orm"
import { drizzle } from "drizzle-orm/postgres-js"
import { runWithRlsScope } from "@vindcom/admin-console-core/rls-scope-storage"
import postgres from "postgres"
import { SCRATCH_TEARDOWN_TIMEOUT_MS } from "#lib/server/pg-test-timeouts.test-fixture.ts"

const repoRoot = join(import.meta.dir, "../../../..")
const migrationsDir = join(repoRoot, "packages/admin-console/migrations")
const scratchDatabase = `admin_console_test_integration_key_${randomBytes(6).toString("hex")}`
const testRole = `integration_key_test_${randomBytes(6).toString("hex")}`
const testPassword = randomBytes(18).toString("hex")
const homeTenant = "55550000-0000-4000-8000-000000000001"
const foreignTenant = "66660000-0000-4000-8000-000000000002"

function configuredUrl(): URL | undefined {
  try {
    return new URL(process.env.DATABASE_URL ?? "")
  } catch {
    return undefined
  }
}

function maintenanceUrl(): string {
  const url = configuredUrl()
  if (!url) throw new Error("DATABASE_URL is not configured")
  url.pathname = "/postgres"
  return url.toString()
}

function scratchUrl(role?: { username: string; password: string }): string {
  const url = configuredUrl()
  if (!url) throw new Error("DATABASE_URL is not configured")
  url.pathname = `/${scratchDatabase}`
  if (role) {
    url.username = role.username
    url.password = role.password
  }
  return url.toString()
}

async function serverReachable(): Promise<boolean> {
  if (!configuredUrl() || !/test/i.test(configuredUrl()!.pathname)) return false
  const sql = postgres(maintenanceUrl(), { max: 1 })
  try {
    await sql`SELECT 1`
    return true
  } catch {
    return false
  } finally {
    await sql.end()
  }
}

const available = existsSync(migrationsDir) && (await serverReachable())

if (!available && process.env.ELLMGATE_REQUIRE_INTEGRATION_KEY_DB_TEST === "1") {
  throw new Error(
    "Required integration access key PostgreSQL proof cannot run: configure a reachable test DATABASE_URL",
  )
}

if (!available) {
  console.warn("[integration-access-key.postgres] skipped — needs reachable Postgres with a test DATABASE_URL")
}

async function cleanup(): Promise<void> {
  const admin = postgres(maintenanceUrl(), { max: 1 })
  try {
    await admin.unsafe(`DROP DATABASE IF EXISTS "${scratchDatabase}" WITH (FORCE)`)
    await admin.unsafe(`DROP ROLE IF EXISTS "${testRole}"`)
  } finally {
    await admin.end()
  }
}

describe.skipIf(!available)("integration access key RLS and rotation — real Postgres", () => {
  afterAll(cleanup, SCRATCH_TEARDOWN_TIMEOUT_MS)

  test("tenant context gates CRUD and rotation replaces only the persisted hash", async () => {
    const maintenance = postgres(maintenanceUrl(), { max: 1 })
    try {
      await maintenance.unsafe(`CREATE ROLE "${testRole}" LOGIN PASSWORD '${testPassword}'`)
      await maintenance.unsafe(`CREATE DATABASE "${scratchDatabase}"`)
    } finally {
      await maintenance.end()
    }

    const owner = postgres(scratchUrl(), { max: 1 })
    const { initDbForScripts } = await import("#db")
    initDbForScripts(scratchUrl())
    const { runAutoMigrations } = await import("../lib/server/auto-migrate")
    await runAutoMigrations()

    const applied = await owner`SELECT name FROM __migrations WHERE name = '0169_integration_access_key_rotation'`
    expect(applied).toHaveLength(1)
    const beforeRestart = await owner`
      SELECT polname FROM pg_policy
      WHERE polrelid = 'public.integration_access_key'::regclass
        AND polname = 'integration_access_key_tenant_isolation'
    `
    await runAutoMigrations()
    const afterRestart = await owner`
      SELECT polname FROM pg_policy
      WHERE polrelid = 'public.integration_access_key'::regclass
        AND polname = 'integration_access_key_tenant_isolation'
    `
    expect(beforeRestart).toHaveLength(1)
    expect(afterRestart).toEqual(beforeRestart)

    expect(
      await owner`
      SELECT relrowsecurity, relforcerowsecurity FROM pg_class
      WHERE oid = 'public.integration_observed_client_tool'::regclass
    `,
    ).toEqual([{ relrowsecurity: true, relforcerowsecurity: true }])
    expect(
      await owner`
      SELECT relrowsecurity, relforcerowsecurity FROM pg_class
      WHERE oid = 'public.gateway_mcp_tool_allowlist'::regclass
    `,
    ).toEqual([{ relrowsecurity: true, relforcerowsecurity: true }])

    const homeUser = randomUUID()
    const foreignUser = randomUUID()
    const homeKey = randomUUID()
    const foreignKey = randomUUID()
    const homeAccount = randomUUID()
    const foreignAccount = randomUUID()
    const homeServiceUser = randomUUID()
    const foreignServiceUser = randomUUID()
    const homePolicy = randomUUID()
    const foreignPolicy = randomUUID()
    const foreignApproval = randomUUID()
    const initialHash = randomBytes(32).toString("hex")
    const foreignHash = randomBytes(32).toString("hex")

    await owner.begin(async (tx) => {
      await tx`SELECT set_config('app.rls_bypass', 'true', true)`
      await tx`
        INSERT INTO "tenant" ("id", "name", "slug", "entra_directory_id", "idp_directory_id", "audit_signing_key_enc")
        VALUES
          (${homeTenant}, 'Home', 'key-home', ${homeTenant}, ${homeTenant}, ${await testAuditSigningKeyEnc()}),
          (${foreignTenant}, 'Foreign control', 'key-foreign', ${foreignTenant}, ${foreignTenant}, ${await testAuditSigningKeyEnc()})
      `
      await tx`
        INSERT INTO "user" ("id", "tenant_id", "entra_object_id", "idp_user_id", "email", "display_name", "auth_source")
        VALUES
          (${homeUser}, ${homeTenant}, ${homeUser}, ${homeUser}, 'home@example.test', 'Home user', 'oidc'),
          (${foreignUser}, ${foreignTenant}, ${foreignUser}, ${foreignUser}, 'foreign@example.test', 'Foreign user', 'oidc'),
          (${homeServiceUser}, ${homeTenant}, ${`integration:${homeAccount}`}, ${`integration:${homeAccount}`}, 'home-service@example.test', 'Home service', 'integration'),
          (${foreignServiceUser}, ${foreignTenant}, ${`integration:${foreignAccount}`}, ${`integration:${foreignAccount}`}, 'foreign-service@example.test', 'Foreign service', 'integration')
      `
      await tx`
        INSERT INTO "integration_service_account" ("id", "tenant_id", "acting_user_id", "label", "created_by")
        VALUES
          (${homeAccount}, ${homeTenant}, ${homeServiceUser}, 'Home service', ${homeUser}),
          (${foreignAccount}, ${foreignTenant}, ${foreignServiceUser}, 'Foreign service', ${foreignUser})
      `
      await tx`
        INSERT INTO "integration_key_policy" ("id", "tenant_id", "label", "role_ids", "expires_in_hours")
        VALUES
          (${homePolicy}, ${homeTenant}, 'Home policy', ${tx.json([randomUUID()])}, 720),
          (${foreignPolicy}, ${foreignTenant}, 'Foreign policy', ${tx.json([randomUUID()])}, 720)
      `
      await tx`
        INSERT INTO "integration_key_approval" ("id", "tenant_id", "policy_id", "user_id")
        VALUES (${foreignApproval}, ${foreignTenant}, ${foreignPolicy}, ${foreignUser})
      `
      await tx`
        INSERT INTO "integration_access_key"
          ("id", "tenant_id", "acting_user_id", "assigned_user_id", "token_hash", "label", "role_ids", "allowed_model_ids", "ip_allowlist", "created_by")
        VALUES
          (${homeKey}, ${homeTenant}, ${homeUser}, ${homeUser}, ${initialHash}, 'home-key', '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, ${homeUser}),
          (${foreignKey}, ${foreignTenant}, ${foreignUser}, ${foreignUser}, ${foreignHash}, 'foreign-key', '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, ${foreignUser})
      `
    })
    const rollbackRules = readFileSync(join(migrationsDir, "rollback/0311_integration_client_execution_rules.down.sql"), "utf8")
    await owner.unsafe(rollbackRules)
    const rollbackBlocks = readFileSync(join(migrationsDir, "rollback/0310_integration_client_execution_blocks.down.sql"), "utf8")
    await owner.unsafe(rollbackBlocks)
    const rollbackProfile = readFileSync(join(migrationsDir, "rollback/0309_integration_client_execution_profile.down.sql"), "utf8")
    await owner.unsafe(rollbackProfile)
    await owner.unsafe(readFileSync(join(migrationsDir, "0309_integration_client_execution_profile.sql"), "utf8"))
    await owner.unsafe(readFileSync(join(migrationsDir, "0310_integration_client_execution_blocks.sql"), "utf8"))
    expect(await owner`SELECT DISTINCT client_execution_profile FROM integration_access_key`).toEqual([{ client_execution_profile: "standard" }])
    await expect(owner`UPDATE integration_access_key SET client_execution_profile = 'unknown' WHERE id = ${homeKey}`.execute()).rejects.toMatchObject({ code: "23514" })
    await owner.unsafe(readFileSync(join(migrationsDir, "rollback/0308_integration_client_tool_blocks.down.sql"), "utf8"))
    await owner`UPDATE integration_access_key SET allow_client_declared_tools = false, client_tool_policy_configured = true WHERE id = ${homeKey}`
    await owner`UPDATE integration_access_key SET allow_client_declared_tools = false, client_tool_policy_configured = false, revoked = true WHERE id = ${foreignKey}`
    await owner.unsafe(readFileSync(join(migrationsDir, "0308_integration_client_tool_blocks.sql"), "utf8"))
    expect(await owner`SELECT client_tools_enabled, revoked FROM integration_access_key WHERE id = ${homeKey}`).toEqual([{ client_tools_enabled: true, revoked: false }])
    expect(await owner`SELECT client_tools_enabled, revoked FROM integration_access_key WHERE id = ${foreignKey}`).toEqual([{ client_tools_enabled: false, revoked: true }])
    await owner`UPDATE integration_access_key SET revoked = false WHERE id = ${foreignKey}`
    await owner.unsafe(`GRANT USAGE ON SCHEMA public TO "${testRole}"`)
    await owner.unsafe(`GRANT SELECT, INSERT, UPDATE, DELETE ON "integration_access_key" TO "${testRole}"`)
    await owner.unsafe(`GRANT SELECT, INSERT, UPDATE, DELETE ON "integration_service_account" TO "${testRole}"`)
    await owner.unsafe(`GRANT SELECT, INSERT, UPDATE, DELETE ON "integration_observed_client_tool" TO "${testRole}"`)
    await owner.unsafe(`GRANT SELECT, INSERT ON "gateway_mcp_tool_allowlist" TO "${testRole}"`)
    await owner.unsafe(
      `GRANT SELECT, INSERT, UPDATE, DELETE ON "integration_key_policy", "integration_key_approval" TO "${testRole}"`,
    )

    const scoped = postgres(scratchUrl({ username: testRole, password: testPassword }), { max: 1 })
    expect(await scoped`SELECT "id" FROM "integration_access_key"`).toHaveLength(0)
    expect(await scoped`SELECT "id" FROM "integration_service_account"`).toHaveLength(0)
    expect(await scoped`SELECT "id" FROM "integration_key_policy"`).toHaveLength(0)
    expect(await scoped`SELECT "id" FROM "integration_key_approval"`).toHaveLength(0)

    await scoped.begin(async (tx) => {
      await tx`SELECT set_config('app.tenant_id', ${homeTenant}, true)`
      expect(await tx`UPDATE integration_access_key SET client_execution_profile = 'block-shell-v1' RETURNING id`).toEqual([{ id: homeKey }])
    })
    expect(await owner`SELECT client_execution_profile FROM integration_access_key WHERE id = ${foreignKey}`).toEqual([{ client_execution_profile: "standard" }])
    await owner`UPDATE integration_access_key SET client_execution_profile = 'block-shell-code-v1' WHERE id = ${homeKey}`
    await owner`INSERT INTO gateway_mcp_tool_allowlist (tenant_id, integration_access_key_id, capability_kind, capability_name_normalised, is_allowed, enabled)
      VALUES (${homeTenant}, ${homeKey}, 'client_function', 'shell', true, false)`
    await owner.unsafe(readFileSync(join(migrationsDir, "0311_integration_client_execution_rules.sql"), "utf8"))
    expect(await owner`SELECT integration_access_key_id, capability_name_normalised FROM gateway_mcp_tool_allowlist WHERE enabled AND NOT is_allowed ORDER BY capability_name_normalised`).toEqual(
      ["execute", "shell"].map((name) => ({ integration_access_key_id: homeKey, capability_name_normalised: name })),
    )
    await owner`DELETE FROM gateway_mcp_tool_allowlist WHERE integration_access_key_id = ${homeKey}`
    const mappings = [{ tool: "dispatch", operation: "script", path: "payload.source", value: "" }]
    await scoped.begin(async (tx) => {
      await tx`SELECT set_config('app.tenant_id', ${homeTenant}, true)`
      expect(await tx`UPDATE integration_access_key SET client_execution_rules = ${tx.json(mappings)} RETURNING id`).toEqual([{ id: homeKey }])
    })
    expect(await owner`SELECT client_execution_rules FROM integration_access_key WHERE id = ${homeKey}`).toEqual([{ client_execution_rules: mappings }])
    expect(await owner`SELECT client_execution_rules FROM integration_access_key WHERE id = ${foreignKey}`).toEqual([{ client_execution_rules: [] }])
    await expect(owner`UPDATE integration_access_key SET client_execution_rules = ${owner.json(Array(33).fill(mappings[0]))}`.execute()).rejects.toMatchObject({ code: "23514" })
    await owner`UPDATE integration_access_key SET client_execution_rules = '[]' WHERE id = ${homeKey}`

    const { listObservedClientTools, storeObservedClientTools } = await import(
      "../lib/server/integration-observed-client-tools"
    )
    await storeObservedClientTools(homeTenant, homeKey, ["Search", "Search", "read_dir"])
    await storeObservedClientTools(foreignTenant, foreignKey, ["foreign_control"])
    const initialCatalogue = await listObservedClientTools(homeTenant, homeKey)
    expect(initialCatalogue.map(({ name }) => name)).toEqual(["Search", "read_dir"])
    expect(await scoped`SELECT "name" FROM "integration_observed_client_tool"`).toHaveLength(0)
    await expect(listObservedClientTools(homeTenant, foreignKey)).rejects.toMatchObject({ status: 404 })
    await expect(storeObservedClientTools(homeTenant, foreignKey, ["untrusted"])).rejects.toMatchObject({ status: 404 })
    await scoped.begin(async (tx) => {
      await tx`SELECT set_config('app.tenant_id', ${homeTenant}, true)`
      expect((await tx`SELECT "name" FROM "integration_observed_client_tool"`).map(({ name }) => name).sort()).toEqual([
        "Search",
        "read_dir",
      ])
      await expect(
        tx.savepoint(
          (savepoint) => savepoint`
        INSERT INTO "integration_observed_client_tool" ("tenant_id", "integration_access_key_id", "name")
        VALUES (${homeTenant}, ${foreignKey}, 'wrong_key')
      `,
        ),
      ).rejects.toMatchObject({ code: "23503" })
      await expect(
        tx.savepoint(
          (savepoint) => savepoint`
        INSERT INTO "integration_observed_client_tool" ("tenant_id", "integration_access_key_id", "name")
        VALUES (${homeTenant}, ${homeKey}, 'invalid name')
      `,
        ),
      ).rejects.toMatchObject({ code: "23514" })
      await expect(
        tx.savepoint(
          (savepoint) => savepoint`
        INSERT INTO "integration_observed_client_tool" ("tenant_id", "integration_access_key_id", "name")
        VALUES (${foreignTenant}, ${foreignKey}, 'forbidden')
      `,
        ),
      ).rejects.toMatchObject({ code: "42501" })
    })

    await owner`
      INSERT INTO "gateway_mcp_tool_allowlist" ("tenant_id", "integration_access_key_id", "capability_kind", "capability_name_normalised")
      VALUES
        (${homeTenant}, ${homeKey}, 'client_function', 'Search'),
        (${homeTenant}, ${homeKey}, 'function_tool', 'search'),
        (${homeTenant}, ${homeKey}, 'mcp_tool', 'jira.search'),
        (${foreignTenant}, ${foreignKey}, 'client_function', 'ForeignSearch')
    `
    expect(await scoped`SELECT "id" FROM "gateway_mcp_tool_allowlist"`).toHaveLength(0)
    await scoped.begin(async (tx) => {
      await tx`SELECT set_config('app.tenant_id', ${homeTenant}, true)`
      expect(await tx`SELECT "id" FROM "gateway_mcp_tool_allowlist"`).toHaveLength(3)
      await expect(
        tx.savepoint(
          (savepoint) => savepoint`
        INSERT INTO "gateway_mcp_tool_allowlist" ("tenant_id", "integration_access_key_id", "capability_kind", "capability_name_normalised")
        VALUES (${homeTenant}, ${foreignKey}, 'client_function', 'Denied')
      `,
        ),
      ).rejects.toMatchObject({ code: "23503" })
      await expect(
        tx.savepoint(
          (savepoint) => savepoint`
        INSERT INTO "gateway_mcp_tool_allowlist" ("tenant_id", "integration_access_key_id", "capability_kind", "capability_name_normalised")
        VALUES (${homeTenant}, ${homeKey}, 'client_function', 'jira.search')
      `,
        ),
      ).rejects.toMatchObject({ code: "23514" })
    })
    const { listGatewayMcpToolAllowlistEntries } = await import("../lib/server/gateway-mcp-tool-allowlist-store")
    const legacyAllowlist = await listGatewayMcpToolAllowlistEntries({
      tenantId: homeTenant,
      integrationAccessKeyId: homeKey,
    })
    const clientAllowlist = await listGatewayMcpToolAllowlistEntries({
      tenantId: homeTenant,
      integrationAccessKeyId: homeKey,
      capabilityKind: "client_function",
    })
    expect(legacyAllowlist.ok && legacyAllowlist.allowlistEntriesForHelper.toSorted()).toEqual(["jira.search", "search"])
    expect(clientAllowlist).toMatchObject({ ok: true, blocklistEntriesForHelper: [], allowlistEntriesForHelper: [] })

    await owner`UPDATE integration_access_key SET client_tools_enabled = true WHERE id = ${homeKey}`
    await owner`UPDATE gateway_mcp_tool_allowlist SET enabled = false WHERE integration_access_key_id = ${homeKey} AND capability_kind = 'client_function'`
    const clientScope = { tenantId: homeTenant, integrationAccessKeyId: homeKey, capabilityKind: "client_function" as const }
    expect(await listGatewayMcpToolAllowlistEntries(clientScope)).toMatchObject({
      ok: true, policyVersion: "client-tool-blocklist-v1", allowlistEntriesForHelper: [],
    })
    await owner`DELETE FROM gateway_mcp_tool_allowlist WHERE integration_access_key_id = ${homeKey} AND capability_kind = 'client_function'`
    expect(await listGatewayMcpToolAllowlistEntries(clientScope)).toMatchObject({
      ok: true, policyVersion: "client-tool-blocklist-v1", allowlistEntriesForHelper: [],
    })
    await owner`INSERT INTO integration_observed_client_tool (tenant_id, integration_access_key_id, name, first_seen_at, last_seen_at)
      VALUES (${homeTenant}, ${homeKey}, 'expired_observation', now() - interval '40 days', now() - interval '31 days')`
    expect((await listObservedClientTools(homeTenant, homeKey)).map(({ name }) => name)).not.toContain("expired_observation")

    await owner`INSERT INTO gateway_mcp_tool_allowlist (tenant_id, integration_access_key_id, capability_kind, capability_name_normalised, is_allowed)
      VALUES (${homeTenant}, ${homeKey}, 'client_function', 'write', false)`
    await storeObservedClientTools(homeTenant, homeKey, ["write"])
    await owner`UPDATE integration_observed_client_tool SET first_seen_at = now() - interval '40 days', last_seen_at = now() - interval '31 days' WHERE integration_access_key_id = ${homeKey} AND name = 'write'`
    await owner`DELETE FROM integration_observed_client_tool WHERE last_seen_at < now() - interval '30 days'`
    expect(await listGatewayMcpToolAllowlistEntries(clientScope)).toMatchObject({ ok: true, blocklistEntriesForHelper: ["write"] })
    await storeObservedClientTools(homeTenant, homeKey, ["write", "new_tool"])
    expect(await listGatewayMcpToolAllowlistEntries(clientScope)).toMatchObject({ ok: true, blocklistEntriesForHelper: ["write"] })
    await owner`DELETE FROM gateway_mcp_tool_allowlist WHERE integration_access_key_id = ${homeKey} AND capability_kind = 'client_function' AND capability_name_normalised = 'write'`
    expect(await listGatewayMcpToolAllowlistEntries(clientScope)).toMatchObject({ ok: true, blocklistEntriesForHelper: [] })

    const siblingKeys = await scoped.begin(async (tx) => {
      await tx`SELECT set_config('app.tenant_id', ${homeTenant}, true)`
      await tx`SELECT set_config('app.rls_bypass', 'false', true)`
      expect(await tx`SELECT "id" FROM "integration_access_key" WHERE "token_hash" = ${foreignHash}`).toHaveLength(0)
      expect(
        await tx`UPDATE "integration_access_key" SET "label" = 'blocked' WHERE "id" = ${foreignKey} RETURNING "id"`,
      ).toHaveLength(0)

      const ownKey = randomUUID()
      await tx`
        INSERT INTO "integration_access_key"
          ("id", "tenant_id", "acting_user_id", "assigned_user_id", "token_hash", "label", "role_ids", "allowed_model_ids", "ip_allowlist", "created_by")
        VALUES (${ownKey}, ${homeTenant}, ${homeUser}, ${homeUser}, ${randomBytes(32).toString("hex")}, 'own-crud', '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, ${homeUser})
      `
      expect(
        await tx`UPDATE "integration_access_key" SET "label" = 'own-updated' WHERE "id" = ${ownKey} RETURNING "id"`,
      ).toHaveLength(1)
      expect(await tx`DELETE FROM "integration_access_key" WHERE "id" = ${ownKey} RETURNING "id"`).toHaveLength(1)

      expect(await tx`SELECT "id" FROM "integration_service_account"`).toEqual([{ id: homeAccount }])
      expect(
        await tx`UPDATE "integration_service_account" SET "enabled" = false WHERE "id" = ${foreignAccount} RETURNING "id"`,
      ).toHaveLength(0)
      await expect(
        tx.savepoint(
          (savepoint) => savepoint`
          INSERT INTO "integration_service_account" ("id", "tenant_id", "acting_user_id", "label", "created_by")
          VALUES (${randomUUID()}, ${foreignTenant}, ${foreignServiceUser}, 'Blocked service', ${foreignUser})
        `,
        ),
      ).rejects.toMatchObject({ code: "42501" })

      const serviceKey = (actingUserId: string, serviceAccountId: string, assignedUserId: string | null = null) =>
        tx.savepoint(
          (savepoint) => savepoint`
          INSERT INTO "integration_access_key"
            ("id", "tenant_id", "acting_user_id", "assigned_user_id", "service_account_id", "token_hash", "label", "created_by")
          VALUES
            (${randomUUID()}, ${homeTenant}, ${actingUserId}, ${assignedUserId}, ${serviceAccountId},
             ${randomBytes(32).toString("hex")}, 'service-key', ${homeUser})
          RETURNING "id", "token_hash"
        `,
        )

      await expect(serviceKey(homeUser, homeAccount)).rejects.toMatchObject({ code: "23503" })
      await expect(serviceKey(foreignServiceUser, foreignAccount)).rejects.toMatchObject({ code: "23503" })
      await expect(serviceKey(homeServiceUser, homeAccount, homeUser)).rejects.toMatchObject({ code: "23514" })
      const [first] = await serviceKey(homeServiceUser, homeAccount)
      const [second] = await serviceKey(homeServiceUser, homeAccount)
      expect(
        await tx`SELECT "id" FROM "integration_access_key" WHERE "service_account_id" = ${homeAccount}`,
      ).toHaveLength(2)
      return [first!, second!] as const
    })

    await expect(
      scoped.begin(async (tx) => {
        await tx`SELECT set_config('app.tenant_id', ${homeTenant}, true)`
        await tx`SELECT set_config('app.rls_bypass', 'false', true)`
        await tx`
          INSERT INTO "integration_access_key"
            ("id", "tenant_id", "acting_user_id", "token_hash", "label", "role_ids", "allowed_model_ids", "ip_allowlist", "created_by")
          VALUES (${randomUUID()}, ${foreignTenant}, ${homeUser}, ${randomBytes(32).toString("hex")}, 'cross-tenant', '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, ${homeUser})
        `
      }),
    ).rejects.toThrow()

    const firstApproval = randomUUID()
    const firstApprovedHash = randomBytes(32).toString("hex")
    await scoped.begin(async (tx) => {
      await tx`SELECT set_config('app.tenant_id', ${homeTenant}, true)`
      await tx`SELECT set_config('app.rls_bypass', 'false', true)`
      expect(await tx`SELECT "id" FROM "integration_key_policy"`).toEqual([{ id: homePolicy }])
      expect(await tx`SELECT "id" FROM "integration_key_approval"`).toHaveLength(0)
      expect(
        await tx`UPDATE "integration_key_approval" SET "enabled" = false WHERE "id" = ${foreignApproval} RETURNING "id"`,
      ).toHaveLength(0)

      const approval = (id: string, policyId: string, userId: string) =>
        tx.savepoint(
          (savepoint) => savepoint`
          INSERT INTO "integration_key_approval" ("id", "tenant_id", "policy_id", "user_id")
          VALUES (${id}, ${homeTenant}, ${policyId}, ${userId})
        `,
        )

      await approval(firstApproval, homePolicy, homeUser)
      await expect(approval(randomUUID(), homePolicy, homeUser)).rejects.toMatchObject({ code: "23505" })
      await expect(approval(randomUUID(), foreignPolicy, homeUser)).rejects.toMatchObject({ code: "23503" })
      await expect(approval(randomUUID(), homePolicy, foreignUser)).rejects.toMatchObject({ code: "23503" })

      const approvedKey = (
        actingUserId: string,
        assignedUserId: string | null,
        approvalId: string,
        hash = randomBytes(32).toString("hex"),
      ) =>
        tx.savepoint(
          (savepoint) => savepoint`
          INSERT INTO "integration_access_key"
            ("id", "tenant_id", "acting_user_id", "assigned_user_id", "approval_id", "token_hash", "label", "created_by")
          VALUES
            (${randomUUID()}, ${homeTenant}, ${actingUserId}, ${assignedUserId}, ${approvalId},
             ${hash}, 'approved-key', ${homeUser})
        `,
        )

      await approvedKey(homeUser, homeUser, firstApproval, firstApprovedHash)
      await expect(approvedKey(homeUser, null, firstApproval)).rejects.toMatchObject({ code: "23514" })
      await expect(approvedKey(homeServiceUser, homeServiceUser, firstApproval)).rejects.toMatchObject({
        code: "23503",
      })
      await expect(approvedKey(homeUser, homeUser, foreignApproval)).rejects.toMatchObject({ code: "23503" })
      await expect(
        tx.savepoint(
          (savepoint) => savepoint`
          UPDATE "integration_key_approval" SET "policy_id" = ${foreignPolicy} WHERE "id" = ${firstApproval}
        `,
        ),
      ).rejects.toMatchObject({ code: "23514" })
    })
    await scoped.end()

    const {
      findIntegrationKeyByHash,
      hashIntegrationToken,
      integrationKeyHasEnabledAssignedUser,
      integrationKeyTokenIsUsable,
      rotateIntegrationKeyToken,
    } = await import("../lib/server/integration-access-key")
    const [first, second] = siblingKeys
    await storeObservedClientTools(homeTenant, first.id, ["catalog_one", "inspect"])
    await storeObservedClientTools(homeTenant, second.id, ["dispatch_two", "inspect"])
    expect((await listObservedClientTools(homeTenant, first.id)).map(({ name }) => name).sort()).toEqual(["catalog_one", "inspect"])
    expect((await listObservedClientTools(homeTenant, second.id)).map(({ name }) => name).sort()).toEqual(["dispatch_two", "inspect"])
    await owner`UPDATE integration_access_key SET client_execution_rules = ${owner.json(mappings)} WHERE id = ${first.id}`
    const firstKey = (await findIntegrationKeyByHash(first.token_hash, homeTenant))!
    const secondKey = (await findIntegrationKeyByHash(second.token_hash, homeTenant))!
    expect(firstKey.clientExecutionRules).toEqual(mappings)
    expect(secondKey.clientExecutionRules).toEqual([])
    expect(await integrationKeyHasEnabledAssignedUser(firstKey)).toBe(true)
    expect(await integrationKeyHasEnabledAssignedUser(secondKey)).toBe(true)

    await owner`UPDATE "integration_access_key" SET "revoked" = true WHERE "id" = ${first.id}`
    const revoked = (await findIntegrationKeyByHash(first.token_hash, homeTenant))!
    expect(integrationKeyTokenIsUsable(revoked, first.token_hash)).toBe(false)
    expect(integrationKeyTokenIsUsable(secondKey, second.token_hash)).toBe(true)
    expect(await integrationKeyHasEnabledAssignedUser(secondKey)).toBe(true)

    await owner`UPDATE "integration_service_account" SET "enabled" = false WHERE "id" = ${homeAccount}`
    expect(await integrationKeyHasEnabledAssignedUser(firstKey)).toBe(false)
    expect(await integrationKeyHasEnabledAssignedUser(secondKey)).toBe(false)

    const firstApprovedKey = (await findIntegrationKeyByHash(firstApprovedHash, homeTenant))!
    expect(await integrationKeyHasEnabledAssignedUser(firstApprovedKey)).toBe(true)
    await owner`UPDATE "integration_key_approval" SET "enabled" = false WHERE "id" = ${firstApproval}`
    expect(await integrationKeyHasEnabledAssignedUser(firstApprovedKey)).toBe(false)
    await expect(
      owner.begin(async (tx) => {
        await tx`UPDATE "integration_key_approval" SET "enabled" = true WHERE "id" = ${firstApproval}`
      }),
    ).rejects.toMatchObject({ code: "23514" })

    const secondApproval = randomUUID()
    await owner.begin(async (tx) => {
      await tx`
        INSERT INTO "integration_key_approval" ("id", "tenant_id", "policy_id", "user_id")
        VALUES (${secondApproval}, ${homeTenant}, ${homePolicy}, ${homeUser})
      `
      await tx`
        INSERT INTO "integration_access_key"
          ("id", "tenant_id", "acting_user_id", "assigned_user_id", "approval_id", "token_hash", "label",
           "created_by", "revoked", "expires_at")
        VALUES
          (${randomUUID()}, ${homeTenant}, ${homeUser}, ${homeUser}, ${secondApproval},
           ${randomBytes(32).toString("hex")}, 'revoked-approved-key', ${homeUser}, true, now() + interval '1 hour'),
          (${randomUUID()}, ${homeTenant}, ${homeUser}, ${homeUser}, ${secondApproval},
           ${randomBytes(32).toString("hex")}, 'expired-approved-key', ${homeUser}, false, now() - interval '1 hour')
      `
    })
    const { withTenantDbTransaction } = await import("#db")
    const { integrationAccessKeyTable } = await import("#schema")
    const { lockIntegrationKeyApprovalForIssuance } = await import("../lib/server/integration-key-approval")
    const issue = (beforeLock?: (pid: number) => void, afterInsert?: () => Promise<void>) =>
      withTenantDbTransaction(homeTenant, async (tx) => {
        if (beforeLock) {
          const [connection] = await tx.execute<{ pid: number }>(sql`SELECT pg_backend_pid() AS pid`)
          beforeLock(connection!.pid)
        }
        const approval = await lockIntegrationKeyApprovalForIssuance(tx, homeTenant, homeUser, secondApproval)
        expect(approval?.id).toBe(secondApproval)
        const tokenHash = randomBytes(32).toString("hex")
        await tx.insert(integrationAccessKeyTable).values({
          id: randomUUID(),
          tenantId: homeTenant,
          actingUserId: homeUser,
          assignedUserId: homeUser,
          approvalId: secondApproval,
          tokenHash,
          label: "fresh-approved-key",
          createdBy: homeUser,
          expiresAt: new Date(Date.now() + 3_600_000),
        })
        await afterInsert?.()
        return tokenHash
      })

    const inserted = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const contender = Promise.withResolvers<number>()
    const issued = issue(undefined, () => {
      inserted.resolve()
      return release.promise
    })
    await Promise.race([issued, inserted.promise])
    const outcomes = Promise.allSettled([issued, issue(contender.resolve)])
    let blocked = false
    try {
      const contenderPid = await contender.promise
      for (let attempt = 0; attempt < 200 && !blocked; attempt += 1) {
        const [lock] = await owner`SELECT cardinality(pg_blocking_pids(${contenderPid})) > 0 AS blocked`
        blocked = lock!.blocked
        if (!blocked) await Bun.sleep(10)
      }
    } finally {
      release.resolve()
    }
    const [issuedKey, duplicate] = await outcomes
    expect(blocked).toBe(true)
    expect(duplicate).toMatchObject({ status: "rejected", reason: { status: 409, code: "integration_key_exists" } })
    if (issuedKey.status === "rejected") throw issuedKey.reason
    const secondApprovedHash = issuedKey.value
    expect(
      await owner`
      SELECT "token_hash" FROM "integration_access_key"
      WHERE "approval_id" = ${secondApproval} AND "revoked" = false AND "expires_at" > now()
    `,
    ).toEqual([{ token_hash: secondApprovedHash }])
    const secondApprovedKey = (await findIntegrationKeyByHash(secondApprovedHash, homeTenant))!
    expect(await integrationKeyHasEnabledAssignedUser(firstApprovedKey)).toBe(false)
    expect(await integrationKeyHasEnabledAssignedUser(secondApprovedKey)).toBe(true)
    await owner`UPDATE "integration_key_policy" SET "enabled" = false WHERE "id" = ${homePolicy}`
    expect(await integrationKeyHasEnabledAssignedUser(secondApprovedKey)).toBe(false)
    await expect(
      owner.begin(async (tx) => {
        await tx`UPDATE "integration_key_policy" SET "enabled" = true WHERE "id" = ${homePolicy}`
      }),
    ).rejects.toMatchObject({ code: "23514" })

    const rotated = await rotateIntegrationKeyToken({ keyId: homeKey, tenantId: homeTenant })
    expect(rotated.row.id).toBe(homeKey)
    expect(rotated.plaintextToken).toStartWith("igk_")
    expect(rotated.row.tokenHash).toBe(await hashIntegrationToken(rotated.plaintextToken))
    expect(rotated.row.tokenHash).not.toBe(initialHash)
    expect(rotated.row.rotatedAt).toBeInstanceOf(Date)

    await storeObservedClientTools(homeTenant, homeKey, ["Search"])
    const rotatedCatalogue = await listObservedClientTools(homeTenant, homeKey)
    const observedBefore = initialCatalogue.find(({ name }) => name === "Search")!
    const observedAfter = rotatedCatalogue.find(({ name }) => name === "Search")!
    expect(observedAfter.firstSeenAt).toEqual(observedBefore.firstSeenAt)
    expect(observedAfter.lastSeenAt.getTime()).toBeGreaterThan(observedBefore.lastSeenAt.getTime())
    await Promise.all(
      Array.from({ length: 5 }, (_, batch) =>
        storeObservedClientTools(
          homeTenant,
          homeKey,
          Array.from({ length: 64 }, (_, index) => `tool_${batch}_${index}`),
        ),
      ),
    )
    const retained = await listObservedClientTools(homeTenant, homeKey)
    expect(retained).toHaveLength(256)
    expect(retained.every(({ name }) => name.startsWith("tool_"))).toBe(true)
    expect(
      await owner`SELECT count(*)::int AS count FROM "integration_observed_client_tool" WHERE "integration_access_key_id" = ${homeKey}`,
    ).toEqual([{ count: 256 }])

    const { reserveGatewayBudget, settleGatewayBudget } = await import("../lib/server/gateway-budget-reservation")
    const { upsertGatewayBudgetRequestCountPolicy } = await import("../lib/server/gateway-budget-policy-store")
    const policy = await upsertGatewayBudgetRequestCountPolicy({
      tenantId: homeTenant,
      integrationAccessKeyId: homeKey,
      periodType: "daily",
      requestLimit: 1,
      tokenLimit: null,
      estimatedCostLimitMicroCents: null,
    })
    expect(policy.ok).toBe(true)
    expect(
      await upsertGatewayBudgetRequestCountPolicy({
        tenantId: homeTenant,
        integrationAccessKeyId: foreignKey,
        periodType: "daily",
        requestLimit: 1,
      }),
    ).toEqual({ ok: false, reasonCode: "invalid_integration_access_key" })

    const requestA = randomUUID()
    const requestB = randomUUID()
    const reserveInput = (idempotencyKey: string) => ({
      tenantId: homeTenant,
      integrationAccessKeyId: homeKey,
      idempotencyKey,
      provider: "openai",
      model: "gpt-test",
      estimatedInputTokens: null,
      estimatedOutputTokens: null,
    })
    const concurrent = await Promise.all([
      reserveGatewayBudget(reserveInput(requestA)),
      reserveGatewayBudget(reserveInput(requestB)),
    ])
    const allowed = concurrent.filter((result) => result.allowed)
    const denied = concurrent.filter((result) => !result.allowed)
    expect(allowed).toHaveLength(1)
    expect(denied).toHaveLength(1)
    expect(denied[0]).toMatchObject({ allowed: false, reason: "budget_exceeded" })
    expect(allowed[0]).toMatchObject({ requiresOutputBound: false })

    const winnerRequest = concurrent[0]!.allowed ? requestA : requestB
    const winner = allowed[0]!
    expect(await reserveGatewayBudget(reserveInput(winnerRequest))).toMatchObject({
      allowed: true,
      reservationId: "reservationId" in winner ? winner.reservationId : undefined,
      idempotent: true,
      requiresOutputBound: false,
    })
    expect(await reserveGatewayBudget({ ...reserveInput(winnerRequest), model: "different" })).toMatchObject({
      allowed: false,
      reason: "idempotency_key_reused",
    })
    if ("reservationId" in winner) {
      expect(
        await settleGatewayBudget({
          tenantId: homeTenant,
          integrationAccessKeyId: foreignKey,
          reservationId: winner.reservationId,
          actualInputTokens: 1,
          actualOutputTokens: 1,
        }),
      ).toMatchObject({ settled: false, reason: "reservation_not_found" })
      expect(
        await settleGatewayBudget({
          tenantId: homeTenant,
          integrationAccessKeyId: homeKey,
          reservationId: winner.reservationId,
          actualInputTokens: null,
          actualOutputTokens: null,
        }),
      ).toMatchObject({ settled: false, reason: "actual_usage_unknown" })
      const settlement = {
        tenantId: homeTenant,
        integrationAccessKeyId: homeKey,
        reservationId: winner.reservationId,
        actualInputTokens: 10,
        actualOutputTokens: 5,
      }
      expect(await settleGatewayBudget(settlement)).toMatchObject({ settled: true, idempotent: false })
      expect(await settleGatewayBudget(settlement)).toMatchObject({ settled: true, idempotent: true })
    }
    expect(
      await upsertGatewayBudgetRequestCountPolicy({
        tenantId: homeTenant,
        integrationAccessKeyId: homeKey,
        periodType: "daily",
        requestLimit: null,
        tokenLimit: 1_000,
      }),
    ).toMatchObject({ ok: true })
    expect(
      await reserveGatewayBudget({
        ...reserveInput(randomUUID()),
        estimatedInputTokens: 10,
        estimatedOutputTokens: 10,
      }),
    ).toMatchObject({ allowed: true, requiresOutputBound: true })

    await owner.begin(async (tx) => {
      await tx`SELECT set_config('app.rls_bypass', 'true', true)`
      const [persisted] = await tx`SELECT * FROM "integration_access_key" WHERE "id" = ${homeKey}`
      expect(persisted!.id).toBe(homeKey)
      expect(persisted!.token_hash).toBe(rotated.row.tokenHash)
      expect(JSON.stringify(persisted)).not.toContain(rotated.plaintextToken)
    })

    const freshReceiptKey = siblingKeys[1].id
    await owner`
      UPDATE "integration_access_key"
      SET "rotation_receipt_token_enc" = 'fixture-only',
          "rotation_receipt_idempotency_key" = 'fixture',
          "rotation_receipt_overlap_seconds" = 60,
          "rotation_receipt_expires_at" = now() + CASE WHEN "id" = ${freshReceiptKey} THEN interval '1 hour' ELSE interval '-1 hour' END,
          "previous_token_hash" = 'previous-fixture',
          "previous_token_expires_at" = now() + CASE WHEN "id" = ${freshReceiptKey} THEN interval '1 hour' ELSE interval '-1 hour' END
      WHERE "id" IN (${homeKey}, ${foreignKey}, ${freshReceiptKey})
    `
    const { purgeExpiredIntegrationKeyArtifacts } = await import("../lib/server/integration-access-key")
    const receiptClient = postgres(scratchUrl({ username: testRole, password: testPassword }), { max: 1 })
    try {
      const sweep = () =>
        drizzle(receiptClient).transaction((tx) =>
          runWithRlsScope({ tx, mode: "tenant", tenantId: homeTenant }, () =>
            purgeExpiredIntegrationKeyArtifacts(homeTenant),
          ),
        )
      expect(await sweep()).toBe(2)
      expect(await sweep()).toBe(0)
    } finally {
      await receiptClient.end()
    }
    const artifacts = await owner`
      SELECT "id", "rotation_receipt_token_enc", "previous_token_hash" FROM "integration_access_key"
      WHERE "id" IN (${homeKey}, ${foreignKey}, ${freshReceiptKey})
    `
    expect(artifacts.find(({ id }) => id === homeKey)).toEqual({
      id: homeKey,
      rotation_receipt_token_enc: null,
      previous_token_hash: null,
    })
    for (const key of [foreignKey, freshReceiptKey]) {
      expect(artifacts.find(({ id }) => id === key)).toEqual({
        id: key,
        rotation_receipt_token_enc: "fixture-only",
        previous_token_hash: "previous-fixture",
      })
    }

    await owner`UPDATE integration_access_key SET client_execution_rules = ${owner.json(mappings)}, client_tools_enabled = true WHERE id = ${foreignKey}`
    await owner.unsafe(rollbackRules)
    expect(await owner`SELECT client_tools_enabled FROM integration_access_key WHERE id = ${foreignKey}`).toEqual([{ client_tools_enabled: false }])
    await owner`UPDATE integration_access_key SET client_execution_profile = 'block-shell-v1', client_tools_enabled = true WHERE id = ${foreignKey}`
    await owner.unsafe(rollbackBlocks)
    await owner.unsafe(rollbackProfile)
    expect(await owner`SELECT client_tools_enabled FROM integration_access_key WHERE id = ${foreignKey}`).toEqual([{ client_tools_enabled: false }])
    await owner.unsafe(readFileSync(join(migrationsDir, "rollback/0308_integration_client_tool_blocks.down.sql"), "utf8"))
    await owner.unsafe(readFileSync(join(migrationsDir, "rollback/0307_integration_client_tool_policy_latch.down.sql"), "utf8"))
    const [rolledBack] = await owner`SELECT allow_client_declared_tools FROM integration_access_key WHERE id = ${homeKey}`
    expect(rolledBack!.allow_client_declared_tools).toBe(true)
    expect(await owner`SELECT column_name FROM information_schema.columns WHERE table_name = 'integration_access_key' AND column_name = 'client_tool_policy_configured'`).toHaveLength(0)

    await owner.end()
  }, 60_000)
})
