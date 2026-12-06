import { and, eq, inArray, isNotNull, isNull, lte, or, sql } from "drizzle-orm"
import { db } from "#db"
import { auditTrailTable, mcpServerDiscoveryTable, mcpServerTable } from "#schema"
import { MCP_DISCOVERY_CONSOLE_CREDENTIAL_MODES } from "./mcp-discovery-cadence"
import type {
  McpDiscoveryAuditEntry,
  McpDiscoveryDueServer,
  McpDiscoveryScheduleStore,
} from "./mcp-discovery-scheduler"
import { signAuditRow } from "#lib/server/audit-signing.ts"

const AUTO_DISCOVERY_ACTION = "mcp.tools.auto_refresh"

const SERVICE_ACTOR_EMAIL = "mcp-discovery-scheduler"

async function listDueServers(input: { now: Date; limit: number }): Promise<McpDiscoveryDueServer[]> {
  const rows = await db()
    .select({
      tenantId: mcpServerTable.tenantId,
      mcpServerId: mcpServerTable.id,
      serverName: mcpServerTable.name,
      credentialMode: mcpServerTable.credentialMode,
      consecutiveFailureCount: mcpServerDiscoveryTable.consecutiveFailureCount,
    })
    .from(mcpServerTable)
    .leftJoin(
      mcpServerDiscoveryTable,
      and(
        eq(mcpServerDiscoveryTable.tenantId, mcpServerTable.tenantId),
        eq(mcpServerDiscoveryTable.mcpServerId, mcpServerTable.id),
      ),
    )
    .where(
      and(
        eq(mcpServerTable.type, "remote"),
        eq(mcpServerTable.enabled, true),
        eq(mcpServerTable.approvalState, "approved"),
        isNotNull(mcpServerTable.url),
        inArray(mcpServerTable.credentialMode, [...MCP_DISCOVERY_CONSOLE_CREDENTIAL_MODES]),
        or(isNull(mcpServerDiscoveryTable.nextAttemptAt), lte(mcpServerDiscoveryTable.nextAttemptAt, input.now)),
      ),
    )
    .orderBy(sql`${mcpServerDiscoveryTable.nextAttemptAt} ASC NULLS FIRST`, mcpServerTable.id)
    .limit(input.limit)

  return rows.map((row) => ({
    tenantId: row.tenantId,
    mcpServerId: row.mcpServerId,
    serverName: row.serverName,
    credentialMode: row.credentialMode,
    consecutiveFailureCount: row.consecutiveFailureCount ?? 0,
  }))
}

async function claimServer(input: {
  tenantId: string
  mcpServerId: string
  now: Date
  leaseMs: number
}): Promise<boolean> {
  const leaseUntil = new Date(input.now.getTime() + input.leaseMs)
  const claimed = await db()
    .insert(mcpServerDiscoveryTable)
    .values({ tenantId: input.tenantId, mcpServerId: input.mcpServerId, nextAttemptAt: leaseUntil })
    .onConflictDoUpdate({
      target: [mcpServerDiscoveryTable.tenantId, mcpServerDiscoveryTable.mcpServerId],
      set: { nextAttemptAt: leaseUntil },
      setWhere: or(
        isNull(mcpServerDiscoveryTable.nextAttemptAt),
        lte(mcpServerDiscoveryTable.nextAttemptAt, input.now),
      ),
    })
    .returning({ id: mcpServerDiscoveryTable.id })

  return claimed.length > 0
}

async function requeueServer(input: { tenantId: string; mcpServerId: string; now: Date }): Promise<void> {
  await db()
    .insert(mcpServerDiscoveryTable)
    .values({
      tenantId: input.tenantId,
      mcpServerId: input.mcpServerId,
      nextAttemptAt: input.now,
      consecutiveFailureCount: 0,
    })
    .onConflictDoUpdate({
      target: [mcpServerDiscoveryTable.tenantId, mcpServerDiscoveryTable.mcpServerId],
      set: { nextAttemptAt: input.now, consecutiveFailureCount: 0 },
    })
}

async function hasSyncedCatalogue(input: { tenantId: string; mcpServerId: string }): Promise<boolean> {
  const [row] = await db()
    .select({ lastSyncedAt: mcpServerDiscoveryTable.lastSyncedAt })
    .from(mcpServerDiscoveryTable)
    .where(
      and(
        eq(mcpServerDiscoveryTable.tenantId, input.tenantId),
        eq(mcpServerDiscoveryTable.mcpServerId, input.mcpServerId),
      ),
    )
    .limit(1)
  return row?.lastSyncedAt !== null && row?.lastSyncedAt !== undefined
}

async function recordAudit(entry: McpDiscoveryAuditEntry): Promise<void> {
  await db()
    .insert(auditTrailTable)
    .values(
      await signAuditRow({
        tenantId: entry.tenantId,
        actorId: entry.actorId,
        actorEmail: SERVICE_ACTOR_EMAIL,
        action: AUTO_DISCOVERY_ACTION,
        resource: "mcp_server",
        resourceId: entry.mcpServerId,
        details: {
          operation: AUTO_DISCOVERY_ACTION,
          trigger: entry.trigger,
          mcpServerId: entry.mcpServerId,
          discoveryStatus: entry.discoveryStatus,
          added: entry.added,
          removed: entry.removed,
          definitionDrift: entry.definitionDrift,
          descriptionDrift: entry.descriptionDrift,
          rejected: entry.rejected,
          truncated: entry.truncated,
          consecutiveFailureCount: entry.consecutiveFailureCount,
          ...(entry.errorCode ? { errorCode: entry.errorCode } : {}),
        },
        ipAddress: "system",
      }),
    )
}

export function createMcpDiscoveryScheduleStore(): McpDiscoveryScheduleStore {
  return { listDueServers, claimServer, requeueServer, hasSyncedCatalogue, recordAudit }
}
