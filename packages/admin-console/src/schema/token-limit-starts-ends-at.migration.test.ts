import { describe, expect, it } from "bun:test"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"

const repoRoot = join((import.meta as ImportMeta & { dir: string }).dir, "../../../..")
const migrationsDir = join(repoRoot, "packages/admin-console/migrations")
const NAME = "0256_token_limit_starts_ends_at"
const migrationPath = join(migrationsDir, `${NAME}.sql`)
const rollbackPath = join(migrationsDir, `rollback/${NAME}.down.sql`)
const schemaPath = join(repoRoot, "packages/admin-console/src/schema/token-limit.sql.ts")

describe(`${NAME}`, () => {
  it("ships the migration and its rollback", () => {
    expect(existsSync(migrationPath)).toBe(true)
    expect(existsSync(rollbackPath)).toBe(true)
  })

  it("renames the limit window columns to starts_at and ends_at", () => {
    const sql = readFileSync(migrationPath, "utf8")
    expect(sql).toContain('ALTER TABLE "token_limit" RENAME COLUMN "start_date" TO "starts_at"')
    expect(sql).toContain('ALTER TABLE "token_limit" RENAME COLUMN "end_date" TO "ends_at"')
  })

  it("restores the old names and forgets itself on rollback", () => {
    const sql = readFileSync(rollbackPath, "utf8")
    expect(sql).toContain('ALTER TABLE "token_limit" RENAME COLUMN "starts_at" TO "start_date"')
    expect(sql).toContain('ALTER TABLE "token_limit" RENAME COLUMN "ends_at" TO "end_date"')
    expect(sql).toContain(`DELETE FROM "__migrations" WHERE "name" = '${NAME}'`)
  })

  it("keeps the Drizzle schema in step", () => {
    const schema = readFileSync(schemaPath, "utf8")
    expect(schema).toContain('startsAt: timestamp("starts_at", { withTimezone: true }).notNull()')
    expect(schema).toContain('endsAt: timestamp("ends_at", { withTimezone: true })')
  })
})
