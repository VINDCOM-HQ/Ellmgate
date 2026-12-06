import { describe, expect, it } from "bun:test"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"

const repoRoot = join((import.meta as ImportMeta & { dir: string }).dir, "../../../..")
const migrationsDir = join(repoRoot, "packages/admin-console/migrations")
const NAME = "0255_integration_access_key_rotation_idempotency"
const migrationPath = join(migrationsDir, `${NAME}.sql`)
const rollbackPath = join(migrationsDir, `rollback/${NAME}.down.sql`)
const schemaPath = join(repoRoot, "packages/admin-console/src/schema/integration-access-key.sql.ts")

describe(`${NAME}`, () => {
  it("ships the migration and its rollback", () => {
    expect(existsSync(migrationPath)).toBe(true)
    expect(existsSync(rollbackPath)).toBe(true)
  })

  it("replaces the body request id with the Idempotency-Key and the overlap it was used with", () => {
    const sql = readFileSync(migrationPath, "utf8")
    expect(sql).toContain('DROP COLUMN IF EXISTS "rotation_receipt_request_id"')
    expect(sql).toContain('ADD COLUMN IF NOT EXISTS "rotation_receipt_idempotency_key" varchar(128)')
    expect(sql).toContain('ADD COLUMN IF NOT EXISTS "rotation_receipt_overlap_seconds" integer')
    expect(sql).toContain('SET "rotation_receipt_token_enc" = NULL')
  })

  it("restores the request id column and forgets itself on rollback", () => {
    const sql = readFileSync(rollbackPath, "utf8")
    expect(sql).toContain('DROP COLUMN IF EXISTS "rotation_receipt_idempotency_key"')
    expect(sql).toContain('DROP COLUMN IF EXISTS "rotation_receipt_overlap_seconds"')
    expect(sql).toContain('ADD COLUMN IF NOT EXISTS "rotation_receipt_request_id" uuid')
    expect(sql).toContain(`DELETE FROM "__migrations" WHERE "name" = '${NAME}'`)
  })

  it("keeps the Drizzle schema in step", () => {
    const schema = readFileSync(schemaPath, "utf8")
    expect(schema).toContain(
      'rotationReceiptIdempotencyKey: varchar("rotation_receipt_idempotency_key", { length: 128 })',
    )
    expect(schema).toContain('rotationReceiptOverlapSeconds: integer("rotation_receipt_overlap_seconds")')
    expect(schema).not.toContain("rotation_receipt_request_id")
  })
})
