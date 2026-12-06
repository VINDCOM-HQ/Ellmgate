import { afterAll, describe, expect, test } from "bun:test"
import { testAuditSigningKeyEnc } from "#lib/server/audit-signing-keys.test-support.ts"
import { randomBytes } from "node:crypto"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import postgres from "postgres"
import { SCRATCH_TEARDOWN_TIMEOUT_MS } from "./pg-test-timeouts.test-fixture"

const MIGRATION = "0179_mcp_presence_is_approval_grants"
const SCRATCH_DB = `admin_console_test_mcpgrants_${randomBytes(6).toString("hex")}`

const TENANT_ID = "6a11c0de-0000-4000-8000-0000000009b1"
const USER_ID = "6a11c0de-0000-4000-8000-0000000009b2"
const LIVE_SERVER = "6a11c0de-0000-4000-8000-0000000009b3"
const DISABLED_SERVER = "6a11c0de-0000-4000-8000-0000000009b4"
const ARCHIVED_SERVER = "6a11c0de-0000-4000-8000-0000000009b5"
const NARROWED_SERVER = "6a11c0de-0000-4000-8000-0000000009b6"
const STRANDED_TOOL = "6a11c0de-0000-4000-8000-0000000009c1"
const DRIFTED_TOOL = "6a11c0de-0000-4000-8000-0000000009c2"
const BLOCKED_TOOL = "6a11c0de-0000-4000-8000-0000000009c3"
const NARROWED_TOOL = "6a11c0de-0000-4000-8000-0000000009c4"

const DEFINITION_HASH = "a".repeat(64)
const DESCRIPTION_HASH = "b".repeat(64)
const OLD_APPROVED_HASH = "c".repeat(64)
const CATALOGUE_HASH = "d".repeat(64)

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

function urlForDatabase(name: string): string {
  const parsed = baseDatabaseUrl()
  if (!parsed) throw new Error("DATABASE_URL is not configured")
  parsed.pathname = `/${name}`
  return parsed.toString()
}

async function serverReachable(): Promise<boolean> {
  try {
    const admin = postgres(urlForDatabase("postgres"), { max: 1 })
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

const migrationsDir = join(process.cwd(), "migrations")
const rollbackPath = join(migrationsDir, "rollback", `${MIGRATION}.down.sql`)
const available = isDedicatedTestDatabase() && existsSync(rollbackPath) && (await serverReachable())

if (!available) {
  console.warn(
    `[${MIGRATION}] skipped — needs a reachable Postgres, a DATABASE_URL naming a 'test' database, and cwd = packages/admin-console`,
  )
}

function statementsOf(path: string): string[] {
  return readFileSync(path, "utf8")
    .split("--> statement-breakpoint")
    .map((statement) => statement.trim())
    .filter((statement) => statement.length > 0)
}

async function runRollback(sql: postgres.Sql): Promise<void> {
  for (const statement of statementsOf(rollbackPath)) await sql.unsafe(statement)
}

async function toolStates(sql: postgres.Sql): Promise<Record<string, { state: string; approved: string | null }>> {
  const rows = await sql`
    SELECT "id"::text AS id, "approval_state", "approved_definition_hash" FROM "mcp_tool" ORDER BY "id"
  `
  return Object.fromEntries(
    rows.map((row) => [
      row.id as string,
      { state: row.approval_state as string, approved: (row.approved_definition_hash as string | null) ?? null },
    ]),
  )
}

async function tenantDefaultGrants(
  sql: postgres.Sql,
): Promise<Record<string, { effect: string; version: number; hash: string }>> {
  const rows = await sql`
    SELECT "mcp_server_id"::text AS server, "effect", "pinned_catalogue_version", "pinned_catalogue_hash"
    FROM "mcp_server_grant"
    WHERE "principal_type" = 'tenant_default'
    ORDER BY "mcp_server_id"
  `
  return Object.fromEntries(
    rows.map((row) => [
      row.server as string,
      {
        effect: row.effect as string,
        version: Number(row.pinned_catalogue_version),
        hash: row.pinned_catalogue_hash as string,
      },
    ]),
  )
}

async function policyRevision(sql: postgres.Sql): Promise<number> {
  const [row] = await sql`SELECT "policy_revision" FROM "tenant" WHERE "id" = ${TENANT_ID}`
  return Number(row?.policy_revision ?? -1)
}

async function markerPresent(sql: postgres.Sql): Promise<boolean> {
  const rows = await sql`SELECT 1 FROM "__migration_marker" WHERE "marker" = ${MIGRATION}`
  return rows.length > 0
}

async function seedBrokenDeployment(sql: postgres.Sql): Promise<void> {
  await sql`
    INSERT INTO "tenant" ("id", "name", "slug", "entra_directory_id", "idp_directory_id", "audit_signing_key_enc")
    VALUES (${TENANT_ID}, 'MCP Grants Tenant', 'mcp-grants-tenant', ${TENANT_ID}, ${TENANT_ID}, ${await testAuditSigningKeyEnc()})
  `
  await sql`
    INSERT INTO "user" ("id", "tenant_id", "entra_object_id", "idp_user_id", "email", "display_name", "auth_source")
    VALUES (${USER_ID}, ${TENANT_ID}, 'idp-grants', 'idp-grants', 'grants@ellmgate.invalid', 'Grants Admin', 'local')
  `

  const servers: ReadonlyArray<readonly [string, string, string, boolean, string | null]> = [
    [LIVE_SERVER, "live", "approved", true, null],
    [DISABLED_SERVER, "disabled", "approved", false, null],
    [ARCHIVED_SERVER, "archived-legacy", "archived", false, "stdio_decommissioned"],
    [NARROWED_SERVER, "narrowed", "approved", true, null],
  ]
  for (const [id, slug, approvalState, enabled, archivedReason] of servers) {
    await sql`
      INSERT INTO "mcp_server" ("id", "tenant_id", "name", "slug", "type", "url", "enabled", "approval_state", "archived_reason")
      VALUES (
        ${id}, ${TENANT_ID}, ${slug}, ${slug}, 'remote', ${`https://${slug}.invalid/mcp`},
        ${enabled}, ${approvalState}, ${archivedReason}
      )
    `
  }

  await sql`
    INSERT INTO "mcp_server_discovery" ("tenant_id", "mcp_server_id", "catalogue_hash", "catalogue_version")
    VALUES (${TENANT_ID}, ${LIVE_SERVER}, ${CATALOGUE_HASH}, 3)
  `

  const tools: ReadonlyArray<readonly [string, string, string, string, string | null, string | null, number]> = [
    [STRANDED_TOOL, LIVE_SERVER, "create_issue", "pending", null, null, 3],
    [DRIFTED_TOOL, LIVE_SERVER, "delete_repo", "drifted", OLD_APPROVED_HASH, "definition", 2],
    [BLOCKED_TOOL, LIVE_SERVER, "run_shell", "blocked", null, null, 1],
    [NARROWED_TOOL, NARROWED_SERVER, "search", "pending", null, null, 0],
  ]
  for (const [id, serverId, name, state, approvedHash, driftKind, firstSeen] of tools) {
    const slug = serverId === NARROWED_SERVER ? "narrowed" : "live"
    await sql`
      INSERT INTO "mcp_tool" (
        "id", "tenant_id", "mcp_server_id", "tool_name", "wire_name",
        "definition_hash", "description_hash", "approval_state", "approved_definition_hash",
        "drift_kind", "drift_detected_at", "first_seen_catalogue_version"
      )
      VALUES (
        ${id}, ${TENANT_ID}, ${serverId}, ${name}, ${`${slug}__${name}`},
        ${DEFINITION_HASH}, ${DESCRIPTION_HASH}, ${state}, ${approvedHash},
        ${driftKind}, ${driftKind === null ? null : new Date("2026-09-01T00:00:00.000Z")}, ${firstSeen}
      )
    `
  }

  await sql`
    INSERT INTO "mcp_server_grant" (
      "tenant_id", "mcp_server_id", "principal_type", "effect", "pinned_catalogue_hash", "pinned_catalogue_version"
    )
    VALUES (${TENANT_ID}, ${NARROWED_SERVER}, 'tenant_default', 'deny', ${CATALOGUE_HASH}, 0)
  `
}

async function dropScratchDatabase(): Promise<void> {
  const admin = postgres(urlForDatabase("postgres"), { max: 1 })
  try {
    await admin.unsafe(`DROP DATABASE IF EXISTS "${SCRATCH_DB}" WITH (FORCE)`)
  } finally {
    await admin.end()
  }
}

describe.skipIf(!available)(`${MIGRATION} — heals a broken deployment on boot (real Postgres)`, () => {
  afterAll(async () => {
    if (!available) return
    await dropScratchDatabase()
  }, SCRATCH_TEARDOWN_TIMEOUT_MS)

  test("an upgrade makes a configured server usable with no operator command, and repeats cleanly", async () => {
    const admin = postgres(urlForDatabase("postgres"), { max: 1 })
    try {
      await admin.unsafe(`DROP DATABASE IF EXISTS "${SCRATCH_DB}" WITH (FORCE)`)
      await admin.unsafe(`CREATE DATABASE "${SCRATCH_DB}"`)
    } finally {
      await admin.end()
    }

    const { initDbForScripts } = await import("#db")
    initDbForScripts(urlForDatabase(SCRATCH_DB))
    const { runAutoMigrations } = await import("./auto-migrate")
    const { resolveMcpAccess } = await import("./mcp-access")

    await runAutoMigrations()

    const inspector = postgres(urlForDatabase(SCRATCH_DB), { max: 1 })
    try {
      await runRollback(inspector)
      expect(await markerPresent(inspector)).toBe(false)

      await seedBrokenDeployment(inspector)

      const before = await resolveMcpAccess({ tenantId: TENANT_ID, kind: "user", userId: USER_ID })
      expect(before.servers).toEqual([])
      expect(before.allowedTools).toEqual([])

      const revisionBeforeHeal = await policyRevision(inspector)

      await runAutoMigrations()

      const states = await toolStates(inspector)
      expect(states[STRANDED_TOOL]).toEqual({ state: "approved", approved: DEFINITION_HASH })
      expect(states[NARROWED_TOOL]).toEqual({ state: "approved", approved: DEFINITION_HASH })
      expect(states[DRIFTED_TOOL]).toEqual({ state: "drifted", approved: OLD_APPROVED_HASH })
      expect(states[BLOCKED_TOOL]).toEqual({ state: "blocked", approved: null })

      const grants = await tenantDefaultGrants(inspector)
      expect(grants[LIVE_SERVER]).toEqual({ effect: "allow", version: 3, hash: CATALOGUE_HASH })
      expect(grants[DISABLED_SERVER]?.effect).toBe("allow")
      expect(grants[NARROWED_SERVER]?.effect).toBe("deny")
      expect(grants[ARCHIVED_SERVER]).toBeUndefined()
      expect(await policyRevision(inspector)).toBeGreaterThan(revisionBeforeHeal)

      const after = await resolveMcpAccess({ tenantId: TENANT_ID, kind: "user", userId: USER_ID })
      expect(after.servers.map((entry) => entry.mcpServerId)).toEqual([LIVE_SERVER])
      expect(after.servers[0]?.allowedTools).toEqual(["live__create_issue"])
      expect(after.servers[0]?.unavailableReason).toBeNull()
      expect(after.allowedTools.map((entry) => entry.wireName)).toEqual(["live__create_issue"])

      expect(after.allowedTools.map((entry) => entry.mcpToolId)).not.toContain(DRIFTED_TOOL)
      const driftDenial = after.deniedTools.find((entry) => entry.mcpToolId === DRIFTED_TOOL)
      expect(driftDenial).toBeDefined()
      const [driftRow] = await inspector`
        SELECT "approval_state", "previous_definition_hash", "drift_kind", "drift_detected_at"
        FROM "mcp_tool" WHERE "id" = ${DRIFTED_TOOL}
      `
      expect(driftRow?.approval_state).toBe("drifted")
      expect(driftRow?.drift_kind).toBe("definition")
      expect(driftRow?.drift_detected_at).not.toBeNull()
      const blockedDenial = after.deniedTools.find((entry) => entry.mcpToolId === BLOCKED_TOOL)
      expect(blockedDenial?.reason).toBe("tool_blocked")
      const narrowedDenial = after.deniedTools.find((entry) => entry.mcpToolId === NARROWED_TOOL)
      expect(narrowedDenial?.reason).toBe("server_denied")

      const settledStates = await toolStates(inspector)
      const settledGrants = await tenantDefaultGrants(inspector)
      const settledRevision = await policyRevision(inspector)

      await runAutoMigrations()
      await runAutoMigrations()

      expect(await toolStates(inspector)).toEqual(settledStates)
      expect(await tenantDefaultGrants(inspector)).toEqual(settledGrants)
      expect(await policyRevision(inspector)).toBe(settledRevision)
    } finally {
      await inspector.end()
    }
  }, 600_000)

  test("a tool discovered after the grant was written is still reached, because discovery advances the pin", async () => {
    const inspector = postgres(urlForDatabase(SCRATCH_DB), { max: 1 })
    try {
      const { resolveMcpAccess } = await import("./mcp-access")
      const { advanceTenantDefaultCataloguePin } = await import("./mcp-default-grant")
      const laterTool = "6a11c0de-0000-4000-8000-0000000009c5"

      await inspector`
        INSERT INTO "mcp_tool" (
          "id", "tenant_id", "mcp_server_id", "tool_name", "wire_name",
          "definition_hash", "description_hash", "approval_state", "approved_definition_hash",
          "first_seen_catalogue_version"
        )
        VALUES (
          ${laterTool}, ${TENANT_ID}, ${LIVE_SERVER}, 'list_prs', 'live__list_prs',
          ${DEFINITION_HASH}, ${DESCRIPTION_HASH}, 'approved', ${DEFINITION_HASH}, 4
        )
      `

      const outsidePin = await resolveMcpAccess({ tenantId: TENANT_ID, kind: "user", userId: USER_ID })
      expect(outsidePin.deniedTools.find((entry) => entry.mcpToolId === laterTool)?.reason).toBe("not_in_pin")

      await advanceTenantDefaultCataloguePin({
        tenantId: TENANT_ID,
        mcpServerId: LIVE_SERVER,
        catalogueHash: "e".repeat(64),
        catalogueVersion: 4,
      })

      const insidePin = await resolveMcpAccess({ tenantId: TENANT_ID, kind: "user", userId: USER_ID })
      expect(insidePin.allowedTools.map((entry) => entry.wireName).sort()).toEqual([
        "live__create_issue",
        "live__list_prs",
      ])

      await inspector`DELETE FROM "mcp_tool" WHERE "id" = ${laterTool}`
      await advanceTenantDefaultCataloguePin({
        tenantId: TENANT_ID,
        mcpServerId: LIVE_SERVER,
        catalogueHash: CATALOGUE_HASH,
        catalogueVersion: 3,
      })
    } finally {
      await inspector.end()
    }
  }, 120_000)

  test("an explicit deny still beats the tenant-wide default", async () => {
    const inspector = postgres(urlForDatabase(SCRATCH_DB), { max: 1 })
    try {
      const { resolveMcpAccess } = await import("./mcp-access")

      await inspector`
        INSERT INTO "mcp_tool_grant" ("tenant_id", "mcp_tool_id", "principal_type", "principal_user_id", "effect")
        VALUES (${TENANT_ID}, ${STRANDED_TOOL}, 'user', ${USER_ID}, 'deny')
      `
      const denied = await resolveMcpAccess({ tenantId: TENANT_ID, kind: "user", userId: USER_ID })
      expect(denied.allowedTools).toEqual([])
      expect(denied.deniedTools.find((entry) => entry.mcpToolId === STRANDED_TOOL)?.reason).toBe("explicit_deny")
      await inspector`DELETE FROM "mcp_tool_grant" WHERE "mcp_tool_id" = ${STRANDED_TOOL}`

      await inspector`
        INSERT INTO "mcp_server_grant" (
          "tenant_id", "mcp_server_id", "principal_type", "principal_user_id",
          "effect", "pinned_catalogue_hash", "pinned_catalogue_version"
        )
        VALUES (${TENANT_ID}, ${LIVE_SERVER}, 'user', ${USER_ID}, 'deny', ${CATALOGUE_HASH}, 3)
      `
      const serverDenied = await resolveMcpAccess({ tenantId: TENANT_ID, kind: "user", userId: USER_ID })
      expect(serverDenied.allowedTools).toEqual([])
      expect(serverDenied.servers).toEqual([])
      expect(serverDenied.deniedTools.find((entry) => entry.mcpToolId === STRANDED_TOOL)?.reason).toBe("server_denied")
      await inspector`DELETE FROM "mcp_server_grant" WHERE "principal_user_id" = ${USER_ID}`

      const restored = await resolveMcpAccess({ tenantId: TENANT_ID, kind: "user", userId: USER_ID })
      expect(restored.allowedTools.map((entry) => entry.wireName)).toEqual(["live__create_issue"])
    } finally {
      await inspector.end()
    }
  }, 120_000)
})
