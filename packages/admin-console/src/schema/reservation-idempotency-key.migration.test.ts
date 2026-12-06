import { describe, expect, it } from "bun:test"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"

const repoRoot = join((import.meta as ImportMeta & { dir: string }).dir, "../../../..")
const migrationsDir = join(repoRoot, "packages/admin-console/migrations")
const NAME = "0257_reservation_idempotency_key"
const migrationPath = join(migrationsDir, `${NAME}.sql`)
const rollbackPath = join(migrationsDir, `rollback/${NAME}.down.sql`)
const TABLES = [
  { table: "token_limit_reservation", schema: "token-limit-reservation.sql.ts" },
  { table: "gateway_budget_reservation", schema: "gateway-budget-reservation.sql.ts" },
] as const

describe(`${NAME}`, () => {
  it("ships the migration and its rollback", () => {
    expect(existsSync(migrationPath)).toBe(true)
    expect(existsSync(rollbackPath)).toBe(true)
  })

  it("keys both reservation tables by the Idempotency-Key instead of a body request id", () => {
    const sql = readFileSync(migrationPath, "utf8")
    for (const { table } of TABLES) {
      expect(sql).toContain(`ALTER TABLE "${table}" RENAME COLUMN "request_id" TO "idempotency_key"`)
      expect(sql).toContain(`ALTER TABLE "${table}" ALTER COLUMN "idempotency_key" TYPE varchar(128)`)
      expect(sql).toContain(`RENAME TO "${table}_idempotency_uniq"`)
    }
  })

  it("restores the request id columns and forgets itself on rollback", () => {
    const sql = readFileSync(rollbackPath, "utf8")
    for (const { table } of TABLES) {
      expect(sql).toContain(`ALTER TABLE "${table}" RENAME COLUMN "idempotency_key" TO "request_id"`)
      expect(sql).toContain(`ALTER TABLE "${table}" ALTER COLUMN "idempotency_key" TYPE uuid`)
      expect(sql).toContain(`RENAME TO "${table}_request_uniq"`)
    }
    expect(sql).toContain(`DELETE FROM "__migrations" WHERE "name" = '${NAME}'`)
  })

  it("keeps the Drizzle schemas in step", () => {
    for (const { table, schema } of TABLES) {
      const source = readFileSync(join(repoRoot, "packages/admin-console/src/schema", schema), "utf8")
      expect(source).toContain('idempotencyKey: varchar("idempotency_key", { length: 128 }).notNull()')
      expect(source).toContain(`"${table}_idempotency_uniq"`)
      expect(source).not.toContain('"request_id"')
    }
  })
})
