import { describe, expect, it } from "bun:test"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"

const repoRoot = join((import.meta as ImportMeta & { dir: string }).dir, "../../../..")
const migrationsDir = join(repoRoot, "packages/admin-console/migrations")
const NAME = "0252_models_dev_catalog_etag"
const migrationPath = join(migrationsDir, `${NAME}.sql`)
const rollbackPath = join(migrationsDir, `rollback/${NAME}.down.sql`)
const schemaPath = join(repoRoot, "packages/admin-console/src/schema/models-dev-catalog.sql.ts")

describe(`${NAME}`, () => {
  it("ships the migration and its rollback", () => {
    expect(existsSync(migrationPath)).toBe(true)
    expect(existsSync(rollbackPath)).toBe(true)
  })

  it("adds the stored catalogue validator", () => {
    expect(readFileSync(migrationPath, "utf8")).toContain(
      'ALTER TABLE "models_dev_catalog" ADD COLUMN IF NOT EXISTS "etag" varchar(512)',
    )
  })

  it("drops the validator and forgets itself on rollback", () => {
    const sql = readFileSync(rollbackPath, "utf8")
    expect(sql).toContain('ALTER TABLE "models_dev_catalog" DROP COLUMN IF EXISTS "etag"')
    expect(sql).toContain(`DELETE FROM "__migrations" WHERE "name" = '${NAME}'`)
  })

  it("keeps the Drizzle schema in step", () => {
    expect(readFileSync(schemaPath, "utf8")).toContain('etag: varchar("etag", { length: 512 })')
  })
})
