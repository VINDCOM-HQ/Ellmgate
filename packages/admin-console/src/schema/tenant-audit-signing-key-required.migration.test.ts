import { describe, expect, it } from "bun:test"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { getTableColumns } from "drizzle-orm"
import { tenantTable } from "./tenant.sql"

const repoRoot = join((import.meta as ImportMeta & { dir: string }).dir, "../../../..")
const migrationsDir = join(repoRoot, "packages/admin-console/migrations")
const NAME = "0273_tenant_audit_signing_key_required"
const migrationPath = join(migrationsDir, `${NAME}.sql`)
const rollbackPath = join(migrationsDir, `rollback/${NAME}.down.sql`)

describe(NAME, () => {
  it("ships the migration and its rollback", () => {
    expect(existsSync(migrationPath)).toBe(true)
    expect(existsSync(rollbackPath)).toBe(true)
  })

  it("makes the tenant audit signing key required without backfilling or dropping anything", () => {
    const sql = readFileSync(migrationPath, "utf8")
    expect(sql).toContain(`ALTER TABLE "tenant" ALTER COLUMN "audit_signing_key_enc" SET NOT NULL;`)
    expect(sql).not.toMatch(/\bUPDATE\b/i)
    expect(sql).not.toMatch(/\bDROP\b/i)
  })

  it("relaxes the constraint and forgets itself on rollback", () => {
    const sql = readFileSync(rollbackPath, "utf8")
    expect(sql).toContain(`ALTER TABLE "tenant" ALTER COLUMN "audit_signing_key_enc" DROP NOT NULL;`)
    expect(sql.trimEnd().endsWith(`DELETE FROM "__migrations" WHERE "name" = '${NAME}';`)).toBe(true)
  })

  it("keeps the Drizzle schema in step: the key column is required", () => {
    const column = getTableColumns(tenantTable).auditSigningKeyEnc
    expect(column.name).toBe("audit_signing_key_enc")
    expect(column.notNull).toBe(true)
  })
})
