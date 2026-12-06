import { describe, expect, it } from "bun:test"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"

const repoRoot = join((import.meta as ImportMeta & { dir: string }).dir, "../../../..")
const migrationsDir = join(repoRoot, "packages/admin-console/migrations")
const NAME = "0254_web_threat_feed_validators"
const migrationPath = join(migrationsDir, `${NAME}.sql`)
const rollbackPath = join(migrationsDir, `rollback/${NAME}.down.sql`)
const schemaPath = join(repoRoot, "packages/admin-console/src/schema/web-threat-feed.sql.ts")

describe(`${NAME}`, () => {
  it("ships the migration and its rollback", () => {
    expect(existsSync(migrationPath)).toBe(true)
    expect(existsSync(rollbackPath)).toBe(true)
  })

  it("adds the stored conditional GET validators", () => {
    const sql = readFileSync(migrationPath, "utf8")
    expect(sql).toContain('ALTER TABLE "web_threat_feed" ADD COLUMN IF NOT EXISTS "last_etag" varchar(512)')
    expect(sql).toContain('ALTER TABLE "web_threat_feed" ADD COLUMN IF NOT EXISTS "last_modified" varchar(64)')
  })

  it("drops the validators and forgets itself on rollback", () => {
    const sql = readFileSync(rollbackPath, "utf8")
    expect(sql).toContain('ALTER TABLE "web_threat_feed" DROP COLUMN IF EXISTS "last_etag"')
    expect(sql).toContain('ALTER TABLE "web_threat_feed" DROP COLUMN IF EXISTS "last_modified"')
    expect(sql).toContain(`DELETE FROM "__migrations" WHERE "name" = '${NAME}'`)
  })

  it("keeps the Drizzle schema in step", () => {
    const schema = readFileSync(schemaPath, "utf8")
    expect(schema).toContain('lastEtag: varchar("last_etag", { length: 512 })')
    expect(schema).toContain('lastModified: varchar("last_modified", { length: 64 })')
  })
})
