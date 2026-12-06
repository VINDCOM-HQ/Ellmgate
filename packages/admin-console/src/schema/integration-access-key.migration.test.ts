import { describe, expect, it } from "bun:test"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"

const repoRoot = join((import.meta as ImportMeta & { dir: string }).dir, "../../../..")
const migrationPath = join(repoRoot, "packages/admin-console/migrations/0169_integration_access_key_rotation.sql")
const rollbackPath = join(
  repoRoot,
  "packages/admin-console/migrations/rollback/0169_integration_access_key_rotation.down.sql",
)
const schemaPath = join(repoRoot, "packages/admin-console/src/schema/integration-access-key.sql.ts")

describe("0169 integration access key rotation", () => {
  it("ships the rotation timestamp and forced deployment-tenant RLS", () => {
    expect(existsSync(migrationPath)).toBe(true)
    expect(existsSync(rollbackPath)).toBe(true)
    expect(readFileSync(schemaPath, "utf8")).toContain('timestamp("rotated_at", { withTimezone: true })')

    const migration = readFileSync(migrationPath, "utf8")
    expect(migration).toContain('ADD COLUMN IF NOT EXISTS "rotated_at"')
    expect(migration).toContain('ALTER TABLE "integration_access_key" ENABLE ROW LEVEL SECURITY')
    expect(migration).toContain('ALTER TABLE "integration_access_key" FORCE ROW LEVEL SECURITY')
    expect(migration).toContain("integration_access_key_tenant_isolation")
    expect(migration).toContain("current_setting('app.tenant_id', true)")
    expect(migration).toContain('ALTER POLICY "integration_access_key_tenant_isolation"')
    expect(migration).toContain("WITH CHECK")
  })

  it("rolls back the policy and rotation timestamp", () => {
    const rollback = readFileSync(rollbackPath, "utf8")
    expect(rollback).toContain('DROP POLICY IF EXISTS "integration_access_key_tenant_isolation"')
    expect(rollback).toContain('DROP COLUMN IF EXISTS "rotated_at"')
  })
})
