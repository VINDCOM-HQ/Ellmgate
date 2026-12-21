import { describe, expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import {
  GATEWAY_MCP_TOOL_ALLOWLIST_STORE_BOUNDARY,
  buildHelperAllowlistEntries,
  getGatewayMcpToolAllowlistStoreBoundary,
  listGatewayMcpToolAllowlistEntries,
  normalizeMcpCapabilityName,
  type GatewayMcpToolAllowlistDb,
  type GatewayMcpToolAllowlistRow,
} from "./gateway-mcp-tool-allowlist-store"
import { gatewayMcpToolAllowlistTable } from "#schema"

const repoRoot = join((import.meta as ImportMeta & { dir: string }).dir, "../../../../..")
const storeSrc = readFileSync(
  join(repoRoot, "packages/admin-console/src/lib/server/gateway-mcp-tool-allowlist-store.ts"),
  "utf8",
)
const schemaSrc = readFileSync(
  join(repoRoot, "packages/admin-console/src/schema/gateway-mcp-tool-allowlist.sql.ts"),
  "utf8",
)
const migrationSql = readFileSync(
  join(repoRoot, "packages/admin-console/migrations/0148_add_gateway_mcp_tool_allowlist.sql"),
  "utf8",
)

const TENANT_A = "11111111-1111-4111-8111-111111111111"
const TENANT_B = "22222222-2222-4222-8222-222222222222"
const KEY_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
const KEY_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"

function mockDb(rows: GatewayMcpToolAllowlistRow[]): () => GatewayMcpToolAllowlistDb {
  return () =>
    ({
      select: () => ({
        from: () => ({
          where: async () => rows,
        }),
      }),
    }) as unknown as GatewayMcpToolAllowlistDb
}

describe("gateway MCP tool allowlist store", () => {
  it("exposes DB-backed store boundary with Admin allowlist editor and without sandbox claims", () => {
    const boundary = getGatewayMcpToolAllowlistStoreBoundary()
    expect(boundary).toEqual(GATEWAY_MCP_TOOL_ALLOWLIST_STORE_BOUNDARY)
    expect(boundary.storeImplemented).toBe(true)
    expect(boundary.dbBacked).toBe(true)
    expect(boundary.runtimeEnforcementWired).toBe(true)
    expect(boundary.runtimeSurfaces).toEqual(["chat_completions_nonstream", "chat_completions_stream", "responses"])
    expect(boundary.runtimeGovernanceModeEnv).toBe("GATEWAY_MCP_GOVERNANCE")
    expect(boundary.runtimeOffPostureAvailable).toBe(false)
    expect(boundary.adminPolicyEditorAdded).toBe(true)
    expect(boundary.adminPolicyEditorSafeToolNamesOnly).toBe(true)
    expect(boundary.rawToolArgsStored).toBe(false)
    expect(boundary.rawToolResultsStored).toBe(false)
    expect(boundary.connectorCredentialsTouched).toBe(false)
    expect(boundary.toolSandboxingAdded).toBe(false)
    expect(boundary.feedsExistingMcpAllowlistHelper).toBe(true)
    expect(storeSrc).toContain("listGatewayMcpToolAllowlistEntries")
    expect(storeSrc).toContain("upsertGatewayMcpToolAllowlistEntry")
    expect(storeSrc).toContain("listGatewayMcpToolAllowlistEntriesForAdmin")
    expect(storeSrc).not.toContain("packages/gateway/src/routes")
    expect(schemaSrc).toContain('pgTable(\n  "gateway_mcp_tool_allowlist"')
    expect(schemaSrc).not.toContain("jsonb")
    expect(migrationSql).toContain('CREATE TABLE IF NOT EXISTS "gateway_mcp_tool_allowlist"')
    expect(migrationSql).not.toContain("tool_args")
    expect(migrationSql).not.toContain("prompt")
    expect(migrationSql).not.toContain("credential")
  })

  it("normalises and rejects malformed capability names", () => {
    expect(normalizeMcpCapabilityName("  Search.Docs ")).toEqual({
      ok: true,
      value: "search.docs",
    })
    expect(normalizeMcpCapabilityName("")).toEqual({
      ok: false,
      reasonCode: "malformed_capability",
    })
    expect(normalizeMcpCapabilityName("../etc/passwd")).toEqual({
      ok: false,
      reasonCode: "malformed_capability",
    })
    expect(normalizeMcpCapabilityName("/abs")).toEqual({
      ok: false,
      reasonCode: "malformed_capability",
    })
    expect(normalizeMcpCapabilityName("bad name")).toEqual({
      ok: false,
      reasonCode: "malformed_capability",
    })
  })

  it("returns only enabled allowed entries and feeds helper allowlist strings", async () => {
    const result = await listGatewayMcpToolAllowlistEntries(
      { tenantId: TENANT_A, integrationAccessKeyId: KEY_A, capabilityKind: "mcp_tool" },
      {
        db: mockDb([
          {
            capabilityKind: "mcp_tool",
            capabilityNameNormalised: "search.docs",
            isAllowed: true,
            enabled: true,
            policyVersion: "mcp-allowlist-v1",
          },
          {
            capabilityKind: "mcp_tool",
            capabilityNameNormalised: "disabled.tool",
            isAllowed: true,
            enabled: false,
            policyVersion: "mcp-allowlist-v1",
          },
          {
            capabilityKind: "mcp_tool",
            capabilityNameNormalised: "deny.tool",
            isAllowed: false,
            enabled: true,
            policyVersion: "mcp-allowlist-v1",
          },
          {
            capabilityKind: "mcp_tool",
            capabilityNameNormalised: "../evil",
            isAllowed: true,
            enabled: true,
            policyVersion: "mcp-allowlist-v1",
          },
        ]),
      },
    )
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.empty).toBe(false)
    expect(result.allowlistEntriesForHelper).toEqual(["search.docs"])
    expect(result.entries).toEqual([
      {
        capabilityKind: "mcp_tool",
        capabilityNameNormalised: "search.docs",
        policyVersion: "mcp-allowlist-v1",
      },
    ])
    expect(JSON.stringify(result)).not.toContain("prompt")
    expect(JSON.stringify(result)).not.toContain("igk_")
    expect(JSON.stringify(result)).not.toContain("tool_args")
    expect(buildHelperAllowlistEntries(result.entries)).toEqual(["search.docs"])
  })

  it("keeps client rules separate and applies exact tool names", async () => {
    const deps = {
      db: mockDb([
        {
          capabilityKind: "function_tool",
          capabilityNameNormalised: "read",
          isAllowed: true,
          enabled: true,
          policyVersion: "mcp-allowlist-v1",
        },
        {
          capabilityKind: "client_function",
          capabilityNameNormalised: "read",
          isAllowed: false,
          enabled: true,
          policyVersion: "client-tool-blocklist-v1",
        },
        {
          capabilityKind: "client_function",
          capabilityNameNormalised: "Read",
          isAllowed: true,
          enabled: true,
          policyVersion: "client-tool-blocklist-v1",
        },
      ]),
    }
    const scope = { tenantId: TENANT_A, integrationAccessKeyId: KEY_A }
    const managed = await listGatewayMcpToolAllowlistEntries(scope, deps)
    expect(managed).toMatchObject({ ok: true, allowlistEntriesForHelper: ["read"] })
    const client = await listGatewayMcpToolAllowlistEntries(
      { ...scope, capabilityKind: "client_function" },
      deps,
    )
    expect(client).toMatchObject({
      ok: true,
      policyVersion: "client-tool-blocklist-v1",
      blocklistEntriesForHelper: ["read"],
    })
  })

  it("returns only explicit blocks and treats missing rules as unblocked", async () => {
    const scope = { tenantId: TENANT_A, integrationAccessKeyId: KEY_A, capabilityKind: "client_function" as const }
    const deny = {
      capabilityKind: "client_function",
      capabilityNameNormalised: "read",
      isAllowed: false,
      enabled: true,
      policyVersion: "client-tool-blocklist-v1",
    }
    expect(await listGatewayMcpToolAllowlistEntries(scope, { db: mockDb([deny]) })).toMatchObject({
      ok: true,
      policyVersion: "client-tool-blocklist-v1",
      blocklistEntriesForHelper: ["read"],
      allowlistEntriesForHelper: [],
    })
    expect(await listGatewayMcpToolAllowlistEntries(scope, { db: mockDb([]) })).toMatchObject({
      ok: true,
      policyVersion: "client-tool-blocklist-v1",
      allowlistEntriesForHelper: [],
    })
  })

  it("treats missing allowlist as empty for documented deny-by-default helper feed", async () => {
    const result = await listGatewayMcpToolAllowlistEntries(
      { tenantId: TENANT_A, integrationAccessKeyId: KEY_A },
      { db: mockDb([]) },
    )
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.empty).toBe(true)
    expect(result.allowlistEntriesForHelper).toEqual([])
  })

  it("unblocks after its last block is deleted", async () => {
    const result = await listGatewayMcpToolAllowlistEntries(
      { tenantId: TENANT_A, integrationAccessKeyId: KEY_A, capabilityKind: "client_function" },
      { db: mockDb([]) },
    )
    expect(result).toMatchObject({
      ok: true,
      policyVersion: "client-tool-blocklist-v1",
      allowlistEntriesForHelper: [],
    })
  })

  it("fails closed when the persisted client policy state cannot be read", async () => {
    const result = await listGatewayMcpToolAllowlistEntries(
      { tenantId: TENANT_A, integrationAccessKeyId: KEY_A, capabilityKind: "client_function" },
      { db: () => { throw new Error("unavailable") } },
    )
    expect(result).toEqual({ ok: false, reasonCode: "query_failed" })
  })

  it("rejects client-supplied authority and missing server-derived ids", async () => {
    expect(
      (
        await listGatewayMcpToolAllowlistEntries(
          {
            tenantId: TENANT_A,
            integrationAccessKeyId: KEY_A,
            clientSuppliedTenantId: TENANT_B,
          },
          { db: mockDb([]) },
        )
      ).ok,
    ).toBe(false)
    expect(
      (
        await listGatewayMcpToolAllowlistEntries(
          {
            tenantId: TENANT_A,
            integrationAccessKeyId: KEY_A,
            clientSuppliedUserId: "user-1",
          },
          { db: mockDb([]) },
        )
      ).reasonCode,
    ).toBe("client_authority_rejected")
    expect(
      (
        await listGatewayMcpToolAllowlistEntries(
          {
            tenantId: TENANT_A,
            integrationAccessKeyId: KEY_A,
            clientSuppliedAllowlistAuthority: "allow-all",
          },
          { db: mockDb([]) },
        )
      ).reasonCode,
    ).toBe("client_authority_rejected")
    expect((await listGatewayMcpToolAllowlistEntries({ tenantId: "", integrationAccessKeyId: KEY_A })).reasonCode).toBe(
      "missing_trusted_tenant",
    )
    expect(
      (await listGatewayMcpToolAllowlistEntries({ tenantId: TENANT_A, integrationAccessKeyId: "" })).reasonCode,
    ).toBe("missing_integration_access_key")
  })

  it("keeps tenant and integration-key scoping in the query contract", () => {
    expect(storeSrc).toContain("gatewayMcpToolAllowlistTable.tenantId")
    expect(storeSrc).toContain("gatewayMcpToolAllowlistTable.integrationAccessKeyId")
    expect(storeSrc).toContain("eq(gatewayMcpToolAllowlistTable.tenantId, query.tenantId)")
    expect(storeSrc).toContain("eq(gatewayMcpToolAllowlistTable.integrationAccessKeyId, query.integrationAccessKeyId)")
    expect(storeSrc).toContain("eq(gatewayMcpToolAllowlistTable.enabled, true)")
    expect(storeSrc).toContain("eq(gatewayMcpToolAllowlistTable.isAllowed, true)")
    expect(migrationSql).toContain("gateway_mcp_tool_allowlist_tenant_key_cap_uniq")
    expect(migrationSql).toContain("gateway_mcp_tool_allowlist_tenant_key_idx")
    expect(TENANT_A).not.toBe(TENANT_B)
    expect(KEY_A).not.toBe(KEY_B)
    expect(gatewayMcpToolAllowlistTable).toBeTruthy()
  })

  it("maps query failures to fail-closed store result without leaking payloads", async () => {
    const result = await listGatewayMcpToolAllowlistEntries(
      { tenantId: TENANT_A, integrationAccessKeyId: KEY_A },
      {
        db: () =>
          ({
            select: () => ({
              from: () => ({
                where: async () => {
                  throw new Error("db-down LEAK igk_secret prompt={}")
                },
              }),
            }),
          }) as unknown as GatewayMcpToolAllowlistDb,
      },
    )
    expect(result).toEqual({ ok: false, reasonCode: "query_failed" })
    expect(JSON.stringify(result)).not.toContain("igk_")
    expect(JSON.stringify(result)).not.toContain("prompt")
    expect(JSON.stringify(result)).not.toContain("LEAK")
  })

  it("deduplicates helper allowlist feed and skips invalid kinds", async () => {
    const result = await listGatewayMcpToolAllowlistEntries(
      { tenantId: TENANT_A, integrationAccessKeyId: KEY_A },
      {
        db: mockDb([
          {
            capabilityKind: "mcp_tool",
            capabilityNameNormalised: "Search.Docs",
            isAllowed: true,
            enabled: true,
            policyVersion: "mcp-allowlist-v1",
          },
          {
            capabilityKind: "mcp_tool",
            capabilityNameNormalised: "search.docs",
            isAllowed: true,
            enabled: true,
            policyVersion: "mcp-allowlist-v1",
          },
          {
            capabilityKind: "not_a_kind",
            capabilityNameNormalised: "other",
            isAllowed: true,
            enabled: true,
            policyVersion: "mcp-allowlist-v1",
          },
        ]),
      },
    )
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.allowlistEntriesForHelper).toEqual(["search.docs"])
    expect(JSON.stringify(result)).not.toContain("not_a_kind")
  })
})
