import { describe, expect, it } from "bun:test"
import { existsSync, readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"

const repoRoot = join((import.meta as ImportMeta & { dir: string }).dir, "../../../..")
const migrationsDir = join(repoRoot, "packages/admin-console/migrations")
const MIGRATION = "0261_policy_type_content_filter"
const migrationPath = join(migrationsDir, `${MIGRATION}.sql`)
const rollbackPath = join(migrationsDir, `rollback/${MIGRATION}.down.sql`)

describe("0261 the content filter policy type is snake_case", () => {
  it("ships the migration and its rollback", () => {
    expect(existsSync(migrationPath)).toBe(true)
    expect(existsSync(rollbackPath)).toBe(true)
  })

  it("takes the next free number alone", () => {
    const numbers = readdirSync(migrationsDir)
      .filter((name) => name.endsWith(".sql"))
      .map((name) => name.slice(0, 4))
    expect(numbers.filter((number) => number === "0261")).toEqual(["0261"])
    expect(numbers).toContain("0260")
  })

  it("rewrites the stored type and the rollback restores it", () => {
    expect(readFileSync(migrationPath, "utf8")).toContain(
      `UPDATE "policy" SET "type" = 'content_filter' WHERE "type" = 'content-filter';`,
    )
    expect(readFileSync(rollbackPath, "utf8")).toContain(
      `UPDATE "policy" SET "type" = 'content-filter' WHERE "type" = 'content_filter';`,
    )
  })
})
