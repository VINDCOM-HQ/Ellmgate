import { describe, expect, it } from "bun:test"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { getTableColumns } from "drizzle-orm"
import { declarativePluginTable } from "./declarative-plugin.sql"
import { llmConfigTable } from "./llm-config.sql"
import { mcpServerTable } from "./mcp-server.sql"

const repoRoot = join((import.meta as ImportMeta & { dir: string }).dir, "../../../..")
const migrationsDir = join(repoRoot, "packages/admin-console/migrations")
const NAME = "0274_drop_plaintext_secret_columns"
const migrationPath = join(migrationsDir, `${NAME}.sql`)
const rollbackPath = join(migrationsDir, `rollback/${NAME}.down.sql`)

const DROPPED = [
  { table: "llm_config", column: "provider_config" },
  { table: "mcp_server", column: "secrets" },
  { table: "mcp_server", column: "headers" },
  { table: "declarative_plugin", column: "secrets" },
] as const

const CHECK = "mcp_server_no_plaintext_credential_check"

const columnNames = (table: Parameters<typeof getTableColumns>[0]) =>
  Object.values(getTableColumns(table)).map((column) => column.name)

describe(NAME, () => {
  it("ships the migration and its rollback", () => {
    expect(existsSync(migrationPath)).toBe(true)
    expect(existsSync(rollbackPath)).toBe(true)
  })

  it("drops every plaintext jsonb column and leaves the encrypted siblings alone", () => {
    const sql = readFileSync(migrationPath, "utf8")
    for (const { table, column } of DROPPED) {
      expect(sql).toContain(`ALTER TABLE "${table}" DROP COLUMN IF EXISTS "${column}";`)
    }
    expect(sql).not.toMatch(/_enc"/)
    expect(sql).not.toMatch(/\bDROP\s+TABLE\b/i)
  })

  it("drops the plaintext credential check before the columns it reads", () => {
    const sql = readFileSync(migrationPath, "utf8")
    const dropCheck = sql.indexOf(`ALTER TABLE "mcp_server" DROP CONSTRAINT IF EXISTS "${CHECK}";`)
    const dropColumn = sql.indexOf(`ALTER TABLE "mcp_server" DROP COLUMN IF EXISTS "secrets";`)
    expect(dropCheck).toBeGreaterThan(-1)
    expect(dropCheck).toBeLessThan(dropColumn)
  })

  it("restores the columns with their original shape, the check, and forgets itself on rollback", () => {
    const sql = readFileSync(rollbackPath, "utf8")
    for (const { table, column } of DROPPED) {
      expect(sql).toContain(
        `ALTER TABLE "${table}" ADD COLUMN IF NOT EXISTS "${column}" jsonb DEFAULT '{}'::jsonb NOT NULL;`,
      )
    }
    expect(sql).toContain(`ADD CONSTRAINT "${CHECK}"`)
    expect(sql).toMatch(/NOT VALID;/)
    expect(sql.trimEnd().endsWith(`DELETE FROM "__migrations" WHERE "name" = '${NAME}';`)).toBe(true)
  })

  it("keeps the Drizzle schema in step: the plaintext columns are gone and the ciphertext columns stay", () => {
    expect(columnNames(llmConfigTable)).not.toContain("provider_config")
    expect(columnNames(llmConfigTable)).toContain("provider_config_enc")
    expect(columnNames(mcpServerTable)).not.toContain("secrets")
    expect(columnNames(mcpServerTable)).not.toContain("headers")
    expect(columnNames(mcpServerTable)).toEqual(expect.arrayContaining(["secrets_enc", "headers_enc"]))
    expect(columnNames(declarativePluginTable)).not.toContain("secrets")
    expect(columnNames(declarativePluginTable)).toContain("secrets_enc")
  })
})
