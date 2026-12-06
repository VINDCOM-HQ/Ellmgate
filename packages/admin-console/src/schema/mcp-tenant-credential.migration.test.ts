import { describe, expect, test } from "bun:test"

const credentialMigration = await Bun.file(
  new URL("../../migrations/0174_mcp_tenant_shared_credential.sql", import.meta.url),
).text()

const rlsMigration = await Bun.file(
  new URL("../../migrations/0175_mcp_tenant_isolation_rls.sql", import.meta.url),
).text()

const MCP_TABLES = [
  "mcp_server",
  "mcp_oauth_client",
  "mcp_authorization_server",
  "mcp_server_discovery",
  "mcp_server_connection",
  "mcp_tool",
  "mcp_server_grant",
  "mcp_tool_grant",
] as const

describe("0174 — the dedicated shared credential column", () => {
  test("adds the ciphertext column and its non-secret metadata", () => {
    for (const column of [
      "tenant_credential_enc",
      "tenant_credential_header",
      "tenant_credential_scheme",
      "tenant_credential_updated_at",
      "tenant_credential_updated_by",
    ]) {
      expect(credentialMigration).toContain(`ADD COLUMN IF NOT EXISTS "${column}"`)
    }
  })

  test("binds the credential to the tenant_shared mode in the database, not just the API", () => {
    expect(credentialMigration).toContain(
      'CHECK ("tenant_credential_enc" IS NULL OR "credential_mode" = \'tenant_shared\')',
    )
  })

  test("purges legacy plaintext that the encrypted column already supersedes", () => {
    expect(credentialMigration).toContain("SET \"secrets\" = '{}'::jsonb")
    expect(credentialMigration).toContain("SET \"headers\" = '{}'::jsonb")
    expect(credentialMigration).toContain('WHERE "secrets_enc" IS NOT NULL')
    expect(credentialMigration).toContain('WHERE "headers_enc" IS NOT NULL')
  })

  test("forbids any future write that puts credential material back in the plaintext columns", () => {
    expect(credentialMigration).toContain('"mcp_server_no_plaintext_credential_check"')
    expect(credentialMigration).toContain("COALESCE(\"secrets\", '{}'::jsonb) = '{}'::jsonb")
    expect(credentialMigration).toContain("COALESCE(\"headers\", '{}'::jsonb) = '{}'::jsonb")
    expect(credentialMigration).toContain("NOT VALID")
  })

  test("is re-runnable", () => {
    const guardedAdds = credentialMigration.match(/ADD COLUMN IF NOT EXISTS/g) ?? []
    expect(guardedAdds).toHaveLength(5)
    const constraintGuards = credentialMigration.match(/IF NOT EXISTS \(\s*SELECT 1 FROM pg_constraint/g) ?? []
    expect(constraintGuards).toHaveLength(3)
    expect(credentialMigration).not.toContain("DROP ")
  })
})

describe("0175 — row level security on the MCP tables", () => {
  test("enables RLS and a tenant isolation policy on every MCP table", () => {
    for (const table of MCP_TABLES) {
      expect(rlsMigration).toContain(`ALTER TABLE "${table}" ENABLE ROW LEVEL SECURITY`)
      expect(rlsMigration).toContain(`CREATE POLICY "${table}_tenant_isolation" ON "${table}"`)
    }
  })

  test("the policy denies both reads and writes outside the configured tenant", () => {
    const usingClauses = rlsMigration.match(/USING \("ellmgate_tenant_rls_check"\("tenant_id"\)\)/g) ?? []
    const checkClauses = rlsMigration.match(/WITH CHECK \("ellmgate_tenant_rls_check"\("tenant_id"\)\)/g) ?? []
    expect(usingClauses).toHaveLength(MCP_TABLES.length)
    expect(checkClauses).toHaveLength(MCP_TABLES.length)
  })

  test("reuses the shared predicate the other RLS tables already use", () => {
    expect(rlsMigration).toContain("current_setting('app.tenant_id', true)")
    expect(rlsMigration).toContain("current_setting('app.rls_bypass', true) = 'true'")
    expect(rlsMigration).toContain('CREATE OR REPLACE FUNCTION "ellmgate_tenant_rls_check"')
  })

  test("guards every policy creation", () => {
    const guards = rlsMigration.match(/IF NOT EXISTS \(\s*SELECT 1 FROM pg_policy/g) ?? []
    expect(guards).toHaveLength(MCP_TABLES.length)
  })
})
