import { describe, expect, it } from "bun:test"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"

const repoRoot = join((import.meta as ImportMeta & { dir: string }).dir, "../../../..")
const migrationsDir = join(repoRoot, "packages/admin-console/migrations")
const NAME = "0253_identity_provider_webui_client_secret"
const migrationPath = join(migrationsDir, `${NAME}.sql`)
const rollbackPath = join(migrationsDir, `rollback/${NAME}.down.sql`)
const schemaPath = join(repoRoot, "packages/admin-console/src/schema/identity-provider.sql.ts")

describe(`${NAME}`, () => {
  it("ships the migration and its rollback", () => {
    expect(existsSync(migrationPath)).toBe(true)
    expect(existsSync(rollbackPath)).toBe(true)
  })

  it("adds the encrypted WebUI client secret", () => {
    expect(readFileSync(migrationPath, "utf8")).toContain(
      'ALTER TABLE "identity_provider" ADD COLUMN IF NOT EXISTS "webui_client_secret_enc" text',
    )
  })

  it("drops the secret and forgets itself on rollback", () => {
    const sql = readFileSync(rollbackPath, "utf8")
    expect(sql).toContain('ALTER TABLE "identity_provider" DROP COLUMN IF EXISTS "webui_client_secret_enc"')
    expect(sql).toContain(`DELETE FROM "__migrations" WHERE "name" = '${NAME}'`)
  })

  it("keeps the Drizzle schema in step", () => {
    expect(readFileSync(schemaPath, "utf8")).toContain('webuiClientSecretEnc: text("webui_client_secret_enc")')
  })
})
