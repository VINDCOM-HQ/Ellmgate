import { describe, expect, it } from "bun:test"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"

const repoRoot = join((import.meta as ImportMeta & { dir: string }).dir, "../../../..")
const migrationPath = join(repoRoot, "packages/admin-console/migrations/0151_add_gateway_usage_rollup.sql")
const rollbackPath = join(repoRoot, "packages/admin-console/migrations/rollback/0151_add_gateway_usage_rollup.down.sql")
const schemaPath = join(repoRoot, "packages/admin-console/src/schema/gateway-usage-rollup.sql.ts")

describe("gateway usage rollup migration", () => {
  it("ships Admin DB migration with key/period uniqueness/checks and no payload columns", () => {
    expect(existsSync(migrationPath)).toBe(true)
    expect(existsSync(rollbackPath)).toBe(true)
    expect(existsSync(schemaPath)).toBe(true)
    const sql = readFileSync(migrationPath, "utf8")
    const rollback = readFileSync(rollbackPath, "utf8")
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS "gateway_usage_rollup"')
    expect(sql).toContain("gateway_usage_rollup_grain_uniq")
    expect(sql).toContain("gateway_usage_rollup_tenant_period_idx")
    expect(sql).toContain("gateway_usage_rollup_tenant_key_period_idx")
    expect(sql).toContain("gateway_usage_rollup_period_check")
    expect(sql).toContain("gateway_usage_rollup_completeness_check")
    expect(sql).toContain('REFERENCES "integration_access_key"("id")')
    expect(sql).toContain('REFERENCES "tenant"("id")')
    expect(sql).not.toMatch(/jsonb|tool_args|prompt|completion|credential|secret|invoice|payment|vector/i)
    expect(rollback).toContain('DROP TABLE IF EXISTS "gateway_usage_rollup"')
  })
})
