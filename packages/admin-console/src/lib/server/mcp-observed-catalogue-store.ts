import { and, eq } from "drizzle-orm"
import { GatewayCatalogueApi } from "@vindcom/platform-core/internal-api/gateway-catalogue"
import { db } from "#db"
import { auditTrailTable, mcpServerDiscoveryTable } from "#schema"
import { MCP_DISCOVERY_SERVICE_ACTOR_ID } from "./mcp-discovery-scheduler"
import {
  MCP_OBSERVED_CATALOGUE_TRIGGER,
  type McpObservedCatalogueAuditEntry,
  type McpObservedCatalogueStore,
} from "./mcp-observed-catalogue"
import { signAuditRow } from "#lib/server/audit-signing.ts"

const OBSERVED_CATALOGUE_ACTION = "mcp.tools.gateway_observed"

const SERVICE_ACTOR_EMAIL = "mcp-gateway-observed-catalogue"

async function recordAudit(entry: McpObservedCatalogueAuditEntry): Promise<void> {
  await db()
    .insert(auditTrailTable)
    .values(
      await signAuditRow({
        tenantId: entry.tenantId,
        actorId: MCP_DISCOVERY_SERVICE_ACTOR_ID,
        actorEmail: SERVICE_ACTOR_EMAIL,
        action: OBSERVED_CATALOGUE_ACTION,
        resource: "mcp_server",
        resourceId: entry.mcpServerId,
        details: {
          operation: OBSERVED_CATALOGUE_ACTION,
          trigger: MCP_OBSERVED_CATALOGUE_TRIGGER,
          mcpServerId: entry.mcpServerId,
          observedByUserId: entry.observedByUserId,
          discoveryStatus: entry.discoveryStatus,
          catalogueVersion: entry.catalogueVersion,
          submitted: entry.submitted,
          added: entry.added,
          notObserved: entry.notObserved,
          definitionDrift: entry.definitionDrift,
          descriptionDrift: entry.descriptionDrift,
          rejected: entry.rejected,
          flagged: entry.flagged,
          truncated: entry.truncated,
          ...(entry.errorCode ? { errorCode: entry.errorCode } : {}),
        },
        ipAddress: "system",
      }),
    )
}

export function createMcpObservedCatalogueStore(): McpObservedCatalogueStore {
  return { recordAudit }
}

type StoredDiscoveryRow = typeof mcpServerDiscoveryTable.$inferSelect

export function observedCatalogueOf(row: StoredDiscoveryRow): GatewayCatalogueApi.ObservedCatalogue {
  return GatewayCatalogueApi.ObservedCatalogue.parse({
    mcpServerId: row.mcpServerId,
    status: row.discoveryStatus,
    catalogueVersion: row.catalogueVersion,
    catalogueHash: row.catalogueHash,
    protocolVersion: row.protocolVersion,
    serverInfo: { name: row.serverName, version: row.serverVersion, title: row.serverTitle },
    toolCount: row.toolCount,
    approvedToolCount: row.approvedToolCount,
    blockedToolCount: row.blockedToolCount,
    pendingToolCount: row.pendingToolCount,
    driftedToolCount: row.driftedToolCount,
    lastSyncedAt: row.lastSyncedAt?.toISOString() ?? null,
  })
}

export async function readObservedCatalogue(
  tenantId: string,
  mcpServerId: string,
): Promise<GatewayCatalogueApi.ObservedCatalogue | null> {
  const [row] = await db()
    .select()
    .from(mcpServerDiscoveryTable)
    .where(and(eq(mcpServerDiscoveryTable.tenantId, tenantId), eq(mcpServerDiscoveryTable.mcpServerId, mcpServerId)))
    .limit(1)
  return row ? observedCatalogueOf(row) : null
}
