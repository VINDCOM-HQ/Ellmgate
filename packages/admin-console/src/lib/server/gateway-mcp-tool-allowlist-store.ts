import { and, eq, ne } from "drizzle-orm"
import { db, withTenantDbTransaction } from "#db"
import {
  GATEWAY_MCP_TOOL_ALLOWLIST_POLICY_VERSION,
  gatewayMcpToolAllowlistCapabilityKinds,
  gatewayMcpToolAllowlistTable,
  type GatewayMcpToolAllowlistCapabilityKind,
} from "#schema"

export const GATEWAY_MCP_TOOL_ALLOWLIST_CAPABILITY_MAX_LEN = 128 as const

export const GATEWAY_MCP_TOOL_ALLOWLIST_STORE_BOUNDARY = {
  storeImplemented: true,
  serverOnly: true,
  dbBacked: true,
  runtimeEnforcementWired: true,
  runtimeSurfaces: ["chat_completions_nonstream", "chat_completions_stream", "responses"],
  runtimeGovernanceModeEnv: "GATEWAY_MCP_GOVERNANCE",
  runtimeOffPostureAvailable: false,
  adminPolicyEditorAdded: true,
  adminPolicyEditorSafeToolNamesOnly: true,
  connectorCredentialsTouched: false,
  toolSandboxingAdded: false,
  rawToolArgsStored: false,
  rawToolResultsStored: false,
  promptCompletionStored: false,
  arbitraryMetadataBagsStored: false,
  policyVersion: GATEWAY_MCP_TOOL_ALLOWLIST_POLICY_VERSION,
  tableName: "gateway_mcp_tool_allowlist",
  modulePath: "packages/admin-console/src/lib/server/gateway-mcp-tool-allowlist-store.ts",
  feedsExistingMcpAllowlistHelper: true,
} as const

export type NormalizeMcpCapabilityResult =
  | { ok: true; value: string }
  | { ok: false; reasonCode: "malformed_capability" }

export type GatewayMcpToolAllowlistStoreQuery = {
  tenantId: string
  integrationAccessKeyId: string
  capabilityKind?: GatewayMcpToolAllowlistCapabilityKind
  clientSuppliedTenantId?: string | null
  clientSuppliedUserId?: string | null
  clientSuppliedAllowlistAuthority?: string | null
}

export type GatewayMcpToolAllowlistSafeEntry = {
  capabilityKind: GatewayMcpToolAllowlistCapabilityKind
  capabilityNameNormalised: string
  policyVersion: string
}

export type GatewayMcpToolAllowlistStoreResult =
  | {
      ok: true
      empty: boolean
      policyVersion: string
      entries: GatewayMcpToolAllowlistSafeEntry[]
      allowlistEntriesForHelper: string[]
      blocklistEntriesForHelper?: string[]
    }
  | {
      ok: false
      reasonCode:
        | "missing_trusted_tenant"
        | "missing_integration_access_key"
        | "client_authority_rejected"
        | "invalid_capability_kind"
        | "query_failed"
    }

export type GatewayMcpToolAllowlistRow = {
  capabilityKind: string
  capabilityNameNormalised: string
  isAllowed: boolean
  enabled: boolean
  policyVersion: string
}

export type GatewayMcpToolAllowlistDb = {
  select: (fields: {
    capabilityKind: typeof gatewayMcpToolAllowlistTable.capabilityKind
    capabilityNameNormalised: typeof gatewayMcpToolAllowlistTable.capabilityNameNormalised
    isAllowed: typeof gatewayMcpToolAllowlistTable.isAllowed
    enabled: typeof gatewayMcpToolAllowlistTable.enabled
    policyVersion: typeof gatewayMcpToolAllowlistTable.policyVersion
  }) => {
    from: (table: typeof gatewayMcpToolAllowlistTable) => {
      where: (condition: unknown) => Promise<GatewayMcpToolAllowlistRow[]> | GatewayMcpToolAllowlistRow[]
    }
  }
}

export type ListGatewayMcpToolAllowlistDeps = {
  db?: () => GatewayMcpToolAllowlistDb
}

function nonEmpty(value: string | null | undefined): boolean {
  return typeof value === "string" && value.trim().length > 0
}

export function getGatewayMcpToolAllowlistStoreBoundary() {
  return GATEWAY_MCP_TOOL_ALLOWLIST_STORE_BOUNDARY
}

export function normalizeMcpCapabilityName(raw: string): NormalizeMcpCapabilityResult {
  const trimmed = raw.trim()
  if (trimmed.length === 0 || trimmed.length > GATEWAY_MCP_TOOL_ALLOWLIST_CAPABILITY_MAX_LEN) {
    return { ok: false, reasonCode: "malformed_capability" }
  }
  const lower = trimmed.toLowerCase()
  if (!/^[a-z0-9_./:-]+$/.test(lower)) {
    return { ok: false, reasonCode: "malformed_capability" }
  }
  if (lower.includes("..") || lower.startsWith("/") || lower.startsWith(".")) {
    return { ok: false, reasonCode: "malformed_capability" }
  }
  return { ok: true, value: lower }
}

function normalizeCapabilityForKind(
  kind: GatewayMcpToolAllowlistCapabilityKind,
  name: string,
): NormalizeMcpCapabilityResult {
  if (kind !== "client_function") return normalizeMcpCapabilityName(name)
  return /^[A-Za-z0-9_-]{1,64}$/.test(name)
    ? { ok: true, value: name }
    : { ok: false, reasonCode: "malformed_capability" }
}

function isCapabilityKind(value: string): value is GatewayMcpToolAllowlistCapabilityKind {
  return (gatewayMcpToolAllowlistCapabilityKinds as readonly string[]).includes(value)
}

export function buildHelperAllowlistEntries(entries: GatewayMcpToolAllowlistSafeEntry[]): string[] {
  const out: string[] = []
  for (const entry of entries) {
    if (!out.includes(entry.capabilityNameNormalised)) {
      out.push(entry.capabilityNameNormalised)
    }
  }
  return out
}

export async function listGatewayMcpToolAllowlistEntries(
  query: GatewayMcpToolAllowlistStoreQuery,
  deps: ListGatewayMcpToolAllowlistDeps = {},
): Promise<GatewayMcpToolAllowlistStoreResult> {
  if (!nonEmpty(query.tenantId)) {
    return { ok: false, reasonCode: "missing_trusted_tenant" }
  }
  if (!nonEmpty(query.integrationAccessKeyId)) {
    return { ok: false, reasonCode: "missing_integration_access_key" }
  }
  if (
    nonEmpty(query.clientSuppliedTenantId) ||
    nonEmpty(query.clientSuppliedUserId) ||
    nonEmpty(query.clientSuppliedAllowlistAuthority)
  ) {
    return { ok: false, reasonCode: "client_authority_rejected" }
  }
  if (query.capabilityKind !== undefined && !isCapabilityKind(query.capabilityKind)) {
    return { ok: false, reasonCode: "invalid_capability_kind" }
  }

  const database = deps.db ?? (db as unknown as () => GatewayMcpToolAllowlistDb)

  try {
    const conditions = [
      eq(gatewayMcpToolAllowlistTable.tenantId, query.tenantId),
      eq(gatewayMcpToolAllowlistTable.integrationAccessKeyId, query.integrationAccessKeyId),
      eq(gatewayMcpToolAllowlistTable.enabled, true),
    ]
    const clientTools = query.capabilityKind === "client_function"
    if (!clientTools) conditions.push(eq(gatewayMcpToolAllowlistTable.isAllowed, true))
    if (query.capabilityKind) {
      conditions.push(eq(gatewayMcpToolAllowlistTable.capabilityKind, query.capabilityKind))
    } else {
      conditions.push(ne(gatewayMcpToolAllowlistTable.capabilityKind, "client_function"))
    }

    const readRows = (driver: GatewayMcpToolAllowlistDb) => driver
      .select({
        capabilityKind: gatewayMcpToolAllowlistTable.capabilityKind,
        capabilityNameNormalised: gatewayMcpToolAllowlistTable.capabilityNameNormalised,
        isAllowed: gatewayMcpToolAllowlistTable.isAllowed,
        enabled: gatewayMcpToolAllowlistTable.enabled,
        policyVersion: gatewayMcpToolAllowlistTable.policyVersion,
      })
      .from(gatewayMcpToolAllowlistTable)
      .where(and(...conditions))
    const rows = deps.db
      ? await readRows(database())
      : await withTenantDbTransaction(query.tenantId, async () => readRows(database()))
    const entries: GatewayMcpToolAllowlistSafeEntry[] = []
    for (const row of rows) {
      if (!row.enabled || (clientTools ? row.isAllowed : !row.isAllowed)) continue
      if (!isCapabilityKind(row.capabilityKind)) continue
      if (query.capabilityKind ? row.capabilityKind !== query.capabilityKind : row.capabilityKind === "client_function") {
        continue
      }
      const normalised = normalizeCapabilityForKind(row.capabilityKind, row.capabilityNameNormalised)
      if (!normalised.ok) continue
      entries.push({
        capabilityKind: row.capabilityKind,
        capabilityNameNormalised: normalised.value,
        policyVersion: row.policyVersion || GATEWAY_MCP_TOOL_ALLOWLIST_POLICY_VERSION,
      })
    }

    const allowlistEntriesForHelper = buildHelperAllowlistEntries(entries)
    return {
      ok: true,
      empty: allowlistEntriesForHelper.length === 0,
      policyVersion: clientTools ? "client-tool-blocklist-v1" : GATEWAY_MCP_TOOL_ALLOWLIST_POLICY_VERSION,
      entries,
      allowlistEntriesForHelper: clientTools ? [] : allowlistEntriesForHelper,
      ...(clientTools ? { blocklistEntriesForHelper: allowlistEntriesForHelper } : {}),
    }
  } catch {
    return { ok: false, reasonCode: "query_failed" }
  }
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

export type GatewayMcpToolAllowlistAdminEntry = GatewayMcpToolAllowlistSafeEntry & {
  id: string
  isAllowed: boolean
  enabled: boolean
}

export type GatewayMcpToolAllowlistAdminListResult =
  | {
      ok: true
      empty: boolean
      policyVersion: string
      entries: GatewayMcpToolAllowlistAdminEntry[]
    }
  | {
      ok: false
      reasonCode:
        | "missing_trusted_tenant"
        | "missing_integration_access_key"
        | "invalid_capability_kind"
        | "query_failed"
    }

export type UpsertGatewayMcpToolAllowlistInput = {
  tenantId: string
  integrationAccessKeyId: string
  capabilityKind: GatewayMcpToolAllowlistCapabilityKind
  capabilityName: string
  isAllowed?: boolean
  enabled?: boolean
}

export type UpsertGatewayMcpToolAllowlistResult =
  | { ok: true; entry: GatewayMcpToolAllowlistAdminEntry }
  | {
      ok: false
      reasonCode:
        | "missing_trusted_tenant"
        | "missing_integration_access_key"
        | "invalid_capability_kind"
        | "malformed_capability"
        | "write_failed"
    }

export type DeleteGatewayMcpToolAllowlistResult =
  | { ok: true; deleted: true }
  | {
      ok: false
      reasonCode: "missing_trusted_tenant" | "invalid_entry_id" | "not_found" | "write_failed"
    }

export async function listGatewayMcpToolAllowlistEntriesForAdmin(query: {
  tenantId: string
  integrationAccessKeyId: string
  capabilityKind?: GatewayMcpToolAllowlistCapabilityKind
}): Promise<GatewayMcpToolAllowlistAdminListResult> {
  if (!nonEmpty(query.tenantId)) {
    return { ok: false, reasonCode: "missing_trusted_tenant" }
  }
  if (!nonEmpty(query.integrationAccessKeyId) || !UUID_RE.test(query.integrationAccessKeyId)) {
    return { ok: false, reasonCode: "missing_integration_access_key" }
  }
  if (query.capabilityKind !== undefined && !isCapabilityKind(query.capabilityKind)) {
    return { ok: false, reasonCode: "invalid_capability_kind" }
  }

  try {
    return await withTenantDbTransaction<GatewayMcpToolAllowlistAdminListResult>(query.tenantId, async (tx) => {
      const conditions = [
        eq(gatewayMcpToolAllowlistTable.tenantId, query.tenantId),
        eq(gatewayMcpToolAllowlistTable.integrationAccessKeyId, query.integrationAccessKeyId),
      ]
      if (query.capabilityKind) {
        conditions.push(eq(gatewayMcpToolAllowlistTable.capabilityKind, query.capabilityKind))
      }
      const rows = await tx
        .select({
          id: gatewayMcpToolAllowlistTable.id,
          capabilityKind: gatewayMcpToolAllowlistTable.capabilityKind,
          capabilityNameNormalised: gatewayMcpToolAllowlistTable.capabilityNameNormalised,
          isAllowed: gatewayMcpToolAllowlistTable.isAllowed,
          enabled: gatewayMcpToolAllowlistTable.enabled,
          policyVersion: gatewayMcpToolAllowlistTable.policyVersion,
        })
        .from(gatewayMcpToolAllowlistTable)
        .where(and(...conditions))

      const entries: GatewayMcpToolAllowlistAdminEntry[] = []
      for (const row of rows) {
        if (!isCapabilityKind(row.capabilityKind)) continue
        const normalised = normalizeCapabilityForKind(row.capabilityKind, row.capabilityNameNormalised)
        if (!normalised.ok) continue
        entries.push({
          id: row.id,
          capabilityKind: row.capabilityKind,
          capabilityNameNormalised: normalised.value,
          isAllowed: row.isAllowed,
          enabled: row.enabled,
          policyVersion: row.policyVersion || GATEWAY_MCP_TOOL_ALLOWLIST_POLICY_VERSION,
        })
      }

      return {
        ok: true,
        empty: entries.length === 0,
        policyVersion: GATEWAY_MCP_TOOL_ALLOWLIST_POLICY_VERSION,
        entries,
      }
    })
  } catch {
    return { ok: false, reasonCode: "query_failed" }
  }
}

export type GetGatewayMcpToolAllowlistEntryResult =
  | { ok: true; entry: GatewayMcpToolAllowlistAdminEntry }
  | { ok: false; reasonCode: "missing_trusted_tenant" | "invalid_entry_id" | "not_found" | "query_failed" }

export async function getGatewayMcpToolAllowlistEntryForAdmin(input: {
  tenantId: string
  entryId: string
}): Promise<GetGatewayMcpToolAllowlistEntryResult> {
  if (!nonEmpty(input.tenantId)) return { ok: false, reasonCode: "missing_trusted_tenant" }
  if (!UUID_RE.test(input.entryId)) return { ok: false, reasonCode: "invalid_entry_id" }
  try {
    return await withTenantDbTransaction<GetGatewayMcpToolAllowlistEntryResult>(input.tenantId, async (tx) => {
      const [row] = await tx
        .select({
          id: gatewayMcpToolAllowlistTable.id,
          capabilityKind: gatewayMcpToolAllowlistTable.capabilityKind,
          capabilityNameNormalised: gatewayMcpToolAllowlistTable.capabilityNameNormalised,
          isAllowed: gatewayMcpToolAllowlistTable.isAllowed,
          enabled: gatewayMcpToolAllowlistTable.enabled,
          policyVersion: gatewayMcpToolAllowlistTable.policyVersion,
        })
        .from(gatewayMcpToolAllowlistTable)
        .where(
          and(
            eq(gatewayMcpToolAllowlistTable.id, input.entryId),
            eq(gatewayMcpToolAllowlistTable.tenantId, input.tenantId),
          ),
        )
        .limit(1)
      if (!row || !isCapabilityKind(row.capabilityKind)) return { ok: false, reasonCode: "not_found" }
      const normalised = normalizeCapabilityForKind(row.capabilityKind, row.capabilityNameNormalised)
      if (!normalised.ok) return { ok: false, reasonCode: "not_found" }
      return {
        ok: true,
        entry: {
          id: row.id,
          capabilityKind: row.capabilityKind,
          capabilityNameNormalised: normalised.value,
          isAllowed: row.isAllowed,
          enabled: row.enabled,
          policyVersion: row.policyVersion || GATEWAY_MCP_TOOL_ALLOWLIST_POLICY_VERSION,
        },
      }
    })
  } catch {
    return { ok: false, reasonCode: "query_failed" }
  }
}

export async function upsertGatewayMcpToolAllowlistEntry(
  input: UpsertGatewayMcpToolAllowlistInput,
): Promise<UpsertGatewayMcpToolAllowlistResult> {
  if (!nonEmpty(input.tenantId)) {
    return { ok: false, reasonCode: "missing_trusted_tenant" }
  }
  if (!UUID_RE.test(input.integrationAccessKeyId)) {
    return { ok: false, reasonCode: "missing_integration_access_key" }
  }
  if (!isCapabilityKind(input.capabilityKind)) {
    return { ok: false, reasonCode: "invalid_capability_kind" }
  }
  const normalised = normalizeCapabilityForKind(input.capabilityKind, input.capabilityName)
  if (!normalised.ok) {
    return { ok: false, reasonCode: "malformed_capability" }
  }
  const isAllowed = input.isAllowed ?? true
  const enabled = input.enabled ?? true

  try {
    return await withTenantDbTransaction<UpsertGatewayMcpToolAllowlistResult>(input.tenantId, async (tx) => {
      const existing = await tx
        .select({ id: gatewayMcpToolAllowlistTable.id })
        .from(gatewayMcpToolAllowlistTable)
        .where(
          and(
            eq(gatewayMcpToolAllowlistTable.tenantId, input.tenantId),
            eq(gatewayMcpToolAllowlistTable.integrationAccessKeyId, input.integrationAccessKeyId),
            eq(gatewayMcpToolAllowlistTable.capabilityKind, input.capabilityKind),
            eq(gatewayMcpToolAllowlistTable.capabilityNameNormalised, normalised.value),
          ),
        )

      const existingId = existing[0]?.id
      if (existingId) {
        const [updated] = await tx
          .update(gatewayMcpToolAllowlistTable)
          .set({
            isAllowed,
            enabled,
            policyVersion: GATEWAY_MCP_TOOL_ALLOWLIST_POLICY_VERSION,
          })
          .where(
            and(
              eq(gatewayMcpToolAllowlistTable.id, existingId),
              eq(gatewayMcpToolAllowlistTable.tenantId, input.tenantId),
            ),
          )
          .returning({
            id: gatewayMcpToolAllowlistTable.id,
            capabilityKind: gatewayMcpToolAllowlistTable.capabilityKind,
            capabilityNameNormalised: gatewayMcpToolAllowlistTable.capabilityNameNormalised,
            isAllowed: gatewayMcpToolAllowlistTable.isAllowed,
            enabled: gatewayMcpToolAllowlistTable.enabled,
            policyVersion: gatewayMcpToolAllowlistTable.policyVersion,
          })
        if (!updated || !isCapabilityKind(updated.capabilityKind)) {
          return { ok: false, reasonCode: "write_failed" }
        }
        return {
          ok: true,
          entry: {
            id: updated.id,
            capabilityKind: updated.capabilityKind,
            capabilityNameNormalised: updated.capabilityNameNormalised,
            isAllowed: updated.isAllowed,
            enabled: updated.enabled,
            policyVersion: updated.policyVersion || GATEWAY_MCP_TOOL_ALLOWLIST_POLICY_VERSION,
          },
        }
      }

      const [created] = await tx
        .insert(gatewayMcpToolAllowlistTable)
        .values({
          tenantId: input.tenantId,
          integrationAccessKeyId: input.integrationAccessKeyId,
          capabilityKind: input.capabilityKind,
          capabilityNameNormalised: normalised.value,
          isAllowed,
          enabled,
          policyVersion: GATEWAY_MCP_TOOL_ALLOWLIST_POLICY_VERSION,
        })
        .returning({
          id: gatewayMcpToolAllowlistTable.id,
          capabilityKind: gatewayMcpToolAllowlistTable.capabilityKind,
          capabilityNameNormalised: gatewayMcpToolAllowlistTable.capabilityNameNormalised,
          isAllowed: gatewayMcpToolAllowlistTable.isAllowed,
          enabled: gatewayMcpToolAllowlistTable.enabled,
          policyVersion: gatewayMcpToolAllowlistTable.policyVersion,
        })

      if (!created || !isCapabilityKind(created.capabilityKind)) {
        return { ok: false, reasonCode: "write_failed" }
      }
      return {
        ok: true,
        entry: {
          id: created.id,
          capabilityKind: created.capabilityKind,
          capabilityNameNormalised: created.capabilityNameNormalised,
          isAllowed: created.isAllowed,
          enabled: created.enabled,
          policyVersion: created.policyVersion || GATEWAY_MCP_TOOL_ALLOWLIST_POLICY_VERSION,
        },
      }
    })
  } catch {
    return { ok: false, reasonCode: "write_failed" }
  }
}

export async function deleteGatewayMcpToolAllowlistEntryForAdmin(input: {
  tenantId: string
  entryId: string
}): Promise<DeleteGatewayMcpToolAllowlistResult> {
  if (!nonEmpty(input.tenantId)) {
    return { ok: false, reasonCode: "missing_trusted_tenant" }
  }
  if (!UUID_RE.test(input.entryId)) {
    return { ok: false, reasonCode: "invalid_entry_id" }
  }
  try {
    return await withTenantDbTransaction<DeleteGatewayMcpToolAllowlistResult>(input.tenantId, async (tx) => {
      const deleted = await tx
        .delete(gatewayMcpToolAllowlistTable)
        .where(
          and(
            eq(gatewayMcpToolAllowlistTable.id, input.entryId),
            eq(gatewayMcpToolAllowlistTable.tenantId, input.tenantId),
          ),
        )
        .returning({ id: gatewayMcpToolAllowlistTable.id })
      if (deleted.length === 0) {
        return { ok: false, reasonCode: "not_found" }
      }
      return { ok: true, deleted: true }
    })
  } catch {
    return { ok: false, reasonCode: "write_failed" }
  }
}
