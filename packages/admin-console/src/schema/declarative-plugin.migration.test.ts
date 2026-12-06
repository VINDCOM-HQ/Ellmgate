import { describe, expect, test } from "bun:test"

const migrationPath = new URL("../../migrations/0167_declarative_plugin_rls_revision.sql", import.meta.url)
const migration = await Bun.file(migrationPath).text()

describe("declarative plugin tenant isolation migration", () => {
  test("forces tenant RLS and denies rows outside the configured deployment tenant", () => {
    expect(migration).toContain('ALTER TABLE "declarative_plugin" ENABLE ROW LEVEL SECURITY')
    expect(migration).toContain('ALTER TABLE "declarative_plugin" FORCE ROW LEVEL SECURITY')
    expect(migration).toContain("current_setting('app.tenant_id', true)")
    expect(migration).toContain('WITH CHECK ("ellmgate_tenant_rls_check"("tenant_id"))')
  })

  test("invalidates managed config on every plugin mutation including deletion", () => {
    expect(migration).toContain("AFTER INSERT OR UPDATE OR DELETE")
    expect(migration).toContain('EXECUTE FUNCTION "ellmgate_bump_tenant_policy_revision"()')
  })
})
