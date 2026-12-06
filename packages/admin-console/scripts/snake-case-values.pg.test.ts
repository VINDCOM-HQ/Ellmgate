import { afterAll, beforeAll, describe, expect, it } from "bun:test"
import { testAuditSigningKeyEnc } from "#lib/server/audit-signing-keys.test-support.ts"
import { randomUUID } from "node:crypto"
import { readFile } from "node:fs/promises"
import { join } from "node:path"
import postgres from "postgres"
import { parseMigrationStatements, resolveMigrationsDir, runMigrations, type Sql } from "./run-migrations"
import { MIGRATION_CHAIN_TIMEOUT_MS } from "../src/lib/server/pg-test-timeouts.test-fixture"

const TEST_URL = process.env.SNAKE_CASE_VALUES_MIGRATION_TEST_DATABASE_URL?.trim()
const APP_ROOT = join(import.meta.dir, "..")
const ACTIONS = "0262_permission_action_snake_case"
const AUTH_TYPES = "0263_provider_auth_type_snake_case"
const BOT_KINDS = "0265_bot_revocation_kind_snake_case"
const PLAINTEXT_COLUMNS = "0274_drop_plaintext_secret_columns"
const TENANT = randomUUID()
const SLUG = `snake-values-${TENANT.slice(0, 8)}`

function assertThrowawayDatabase(url: string): void {
  const parsed = new URL(url)
  const name = parsed.pathname.replace(/^\//, "")
  if (!name.includes("test")) throw new Error("refusing to run: database name must contain 'test'")
  if (!["localhost", "127.0.0.1"].includes(parsed.hostname)) throw new Error("refusing to run: host must be local")
}

async function applyFile(sql: Sql, path: string): Promise<void> {
  const content = await readFile(path, "utf-8")
  for (const statement of parseMigrationStatements(content)) {
    await sql.unsafe(statement)
  }
}

const up = (name: string) => join(APP_ROOT, "migrations", `${name}.sql`)
const down = (name: string) => join(APP_ROOT, "migrations", "rollback", `${name}.down.sql`)

describe.skipIf(!TEST_URL)("migrations 0262, 0263 and 0265 snake_case stored values (throwaway Postgres)", () => {
  let sql: Sql
  const policyId = randomUUID()
  const personaId = randomUUID()
  const roleId = randomUUID()
  const toolPermissionId = randomUUID()
  const apiKeyModel = randomUUID()
  const localModel = randomUUID()

  beforeAll(async () => {
    assertThrowawayDatabase(TEST_URL!)
    sql = postgres(TEST_URL!, { max: 1, onnotice: () => {} })
    await runMigrations(sql, {
      migrationsDir: resolveMigrationsDir(APP_ROOT),
      ensurePgvector: false,
    })
    await sql`
      INSERT INTO "tenant" ("id", "name", "slug", "entra_directory_id", "idp_directory_id", "audit_signing_key_enc")
      VALUES (${TENANT}, ${SLUG}, ${SLUG}, ${TENANT}, ${TENANT}, ${await testAuditSigningKeyEnc()})
      ON CONFLICT DO NOTHING
    `
  }, MIGRATION_CHAIN_TIMEOUT_MS)

  afterAll(async () => {
    if (sql) {
      await sql`DELETE FROM "bot_revocation_event" WHERE "tenant_id" = ${TENANT}`
      await sql`DELETE FROM "tool_permission" WHERE "tenant_id" = ${TENANT}`
      await sql`DELETE FROM "role" WHERE "tenant_id" = ${TENANT}`
      await sql`DELETE FROM "policy" WHERE "tenant_id" = ${TENANT}`
      await sql`DELETE FROM "agent_persona" WHERE "tenant_id" = ${TENANT}`
      await sql`DELETE FROM "llm_config" WHERE "tenant_id" = ${TENANT}`
    }
    await sql?.end()
  })

  it("rewrites the session approval action in policies, personas and tool permissions, and back", async () => {
    await applyFile(sql, down(ACTIONS))
    const rules = [
      { permission: "edit", pattern: "*", action: "askAllowSession" },
      { permission: "bash", pattern: "git *", action: "ask" },
    ]
    await sql`
      INSERT INTO "policy" ("id", "tenant_id", "name", "type", "rules")
      VALUES (${policyId}, ${TENANT}, ${"Edits"}, ${"tool"}, ${sql.json(rules)})
    `
    const permission = { edit: { "*.md": "askAllowSession", "*.ts": "ask" }, webfetch: "askAllowSession", bash: "deny" }
    await sql`
      INSERT INTO "agent_persona" ("id", "tenant_id", "name", "prompt", "permission")
      VALUES (${personaId}, ${TENANT}, ${"Reviewer"}, ${"Review."}, ${sql.json(permission)})
    `
    await sql`INSERT INTO "role" ("id", "tenant_id", "name") VALUES (${roleId}, ${TENANT}, ${"Engineers"})`
    await sql`
      INSERT INTO "tool_permission" ("id", "tenant_id", "role_id", "tool_id", "action")
      VALUES (${toolPermissionId}, ${TENANT}, ${roleId}, ${"edit"}, ${"askAllowSession"})
    `

    await applyFile(sql, up(ACTIONS))
    const [policy] = await sql`SELECT "rules" FROM "policy" WHERE "id" = ${policyId}`
    expect(policy?.rules).toEqual([
      { permission: "edit", pattern: "*", action: "ask_allow_session" },
      { permission: "bash", pattern: "git *", action: "ask" },
    ])
    const [persona] = await sql`SELECT "permission" FROM "agent_persona" WHERE "id" = ${personaId}`
    expect(persona?.permission).toEqual({
      edit: { "*.md": "ask_allow_session", "*.ts": "ask" },
      webfetch: "ask_allow_session",
      bash: "deny",
    })
    const [tool] = await sql`SELECT "action" FROM "tool_permission" WHERE "id" = ${toolPermissionId}`
    expect(tool?.action).toBe("ask_allow_session")

    await applyFile(sql, down(ACTIONS))
    const [restored] = await sql`SELECT "rules" FROM "policy" WHERE "id" = ${policyId}`
    expect(restored?.rules).toEqual(rules)
    const [restoredPersona] = await sql`SELECT "permission" FROM "agent_persona" WHERE "id" = ${personaId}`
    expect(restoredPersona?.permission).toEqual(permission)
    await applyFile(sql, up(ACTIONS))
  })

  it("rewrites the stored provider auth type and back without touching other keys", async () => {
    await applyFile(sql, down(PLAINTEXT_COLUMNS))
    await applyFile(sql, down(AUTH_TYPES))
    for (const [id, authType] of [
      [apiKeyModel, "api-key"],
      [localModel, "local"],
    ] as const) {
      await sql`
        INSERT INTO "llm_config" ("id", "tenant_id", "provider_id", "model_id", "provider_config")
        VALUES (${id}, ${TENANT}, ${"openai"}, ${`m-${id.slice(0, 8)}`}, ${sql.json({ authType, baseUrl: "https://x.test" })})
      `
    }
    await applyFile(sql, up(AUTH_TYPES))
    const stored = async (id: string) => {
      const [row] = await sql<{ provider_config: Record<string, unknown> }[]>`
        SELECT "provider_config" FROM "llm_config" WHERE "id" = ${id}
      `
      return row?.provider_config ?? {}
    }
    expect(await stored(apiKeyModel)).toEqual({ authType: "api_key", baseUrl: "https://x.test" })
    expect(await stored(localModel)).toEqual({ authType: "local", baseUrl: "https://x.test" })
    await applyFile(sql, down(AUTH_TYPES))
    expect((await stored(apiKeyModel)).authType).toBe("api-key")
    await applyFile(sql, up(AUTH_TYPES))
    await applyFile(sql, up(PLAINTEXT_COLUMNS))
  })

  it("rewrites the stored bot revocation kinds and their check, and back", async () => {
    await applyFile(sql, down(BOT_KINDS))
    const host = randomUUID()
    const kebab = [
      { kind: "bot-host", botHostId: host, replicaId: null, keyThumbprint: null, userId: null, epoch: null },
      {
        kind: "bot-replica",
        botHostId: host,
        replicaId: randomUUID(),
        keyThumbprint: "R".repeat(43),
        userId: null,
        epoch: null,
      },
      { kind: "bot-epoch", botHostId: host, replicaId: null, keyThumbprint: null, userId: null, epoch: 3 },
      {
        kind: "user-offboarded",
        botHostId: null,
        replicaId: null,
        keyThumbprint: null,
        userId: randomUUID(),
        epoch: null,
      },
    ] as const
    for (const row of kebab) {
      await sql`
        INSERT INTO "bot_revocation_event" ("tenant_id", "kind", "bot_host_id", "replica_id", "key_thumbprint", "user_id", "epoch")
        VALUES (${TENANT}, ${row.kind}, ${row.botHostId}, ${row.replicaId}, ${row.keyThumbprint}, ${row.userId}, ${row.epoch})
      `
    }
    const kinds = async () =>
      (await sql`SELECT "kind" FROM "bot_revocation_event" WHERE "tenant_id" = ${TENANT} ORDER BY "kind"`).map((row) =>
        String(row.kind),
      )
    const probe = randomUUID()
    const insert = (kind: string) =>
      sql`INSERT INTO "bot_revocation_event" ("tenant_id", "kind", "bot_host_id") VALUES (${TENANT}, ${kind}, ${probe})`
    const refusal = (run: Promise<unknown>) =>
      run.then(
        () => undefined,
        (error: { code?: string }) => error.code,
      )

    await applyFile(sql, up(BOT_KINDS))
    expect(await kinds()).toEqual(["bot_epoch", "bot_host", "bot_replica", "user_offboarded"])
    expect(await refusal(insert("bot-host"))).toBe("23514")
    expect(await refusal(insert("bot_host"))).toBeUndefined()
    await sql`DELETE FROM "bot_revocation_event" WHERE "bot_host_id" = ${probe}`

    await applyFile(sql, down(BOT_KINDS))
    expect(await kinds()).toEqual(["bot-epoch", "bot-host", "bot-replica", "user-offboarded"])
    expect(await refusal(insert("bot_host"))).toBe("23514")
    const [tracked] = await sql`SELECT count(*)::int AS n FROM "__migrations" WHERE "name" = ${BOT_KINDS}`
    expect(Number(tracked?.n)).toBe(0)
    await applyFile(sql, up(BOT_KINDS))
    await sql`INSERT INTO "__migrations" ("name") VALUES (${BOT_KINDS})`
  })
})
