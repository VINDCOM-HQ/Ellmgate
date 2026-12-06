import { describe, expect, it } from "bun:test"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"

const repoRoot = join((import.meta as ImportMeta & { dir: string }).dir, "../../../..")
const migrationPath = join(repoRoot, "packages/admin-console/migrations/0149_add_gateway_budget_policy.sql")
const rollbackPath = join(
  repoRoot,
  "packages/admin-console/migrations/rollback/0149_add_gateway_budget_policy.down.sql",
)
const schemaPath = join(repoRoot, "packages/admin-console/src/schema/gateway-budget-policy.sql.ts")

describe("gateway budget policy migration", () => {
  it("ships Admin DB migration with scope uniqueness/checks and no payload columns", () => {
    expect(existsSync(migrationPath)).toBe(true)
    expect(existsSync(rollbackPath)).toBe(true)
    expect(existsSync(schemaPath)).toBe(true)
    const sql = readFileSync(migrationPath, "utf8")
    const rollback = readFileSync(rollbackPath, "utf8")
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS "gateway_budget_policy"')
    expect(sql).toContain("gateway_budget_policy_tenant_scope_uniq")
    expect(sql).toContain("gateway_budget_policy_key_scope_uniq")
    expect(sql).toContain("gateway_budget_policy_tenant_enabled_idx")
    expect(sql).toContain("gateway_budget_policy_tenant_key_enabled_idx")
    expect(sql).toContain("gateway_budget_policy_scope_check")
    expect(sql).toContain("gateway_budget_policy_period_check")
    expect(sql).toContain("gateway_budget_policy_scope_key_check")
    expect(sql).toContain("gateway_budget_policy_limit_presence_check")
    expect(sql).toContain("gateway_budget_policy_request_limit_check")
    expect(sql).toContain("gateway_budget_policy_token_limit_check")
    expect(sql).toContain("gateway_budget_policy_cost_limit_check")
    expect(sql).toContain('REFERENCES "integration_access_key"("id")')
    expect(sql).toContain('REFERENCES "tenant"("id")')
    expect(sql).not.toMatch(/jsonb|tool_args|prompt|completion|credential|secret|invoice|payment/i)
    expect(rollback).toContain('DROP TABLE IF EXISTS "gateway_budget_policy"')
  })
})
