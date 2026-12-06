import { and, eq, inArray, isNull, or, sql, type SQL } from "drizzle-orm"
import { callerMatcher } from "#lib/server/subject-user.ts"
import { db } from "#db"
import { mcpAuthorizationServerTable, mcpServerDiscoveryTable, mcpServerTable, mcpToolTable, userTable } from "#schema"
import type { McpToolApprovalState } from "#schema"
import { normalizeMcpHeaders } from "#lib/mcp-headers.ts"
import { advanceTenantDefaultCataloguePin } from "./mcp-default-grant"
import { nextMcpDiscoverySchedule } from "./mcp-discovery-cadence"
import { readTenantField } from "./secret-fields"
import type { McpExistingToolRow, McpToolIngestPlan } from "./mcp-discovery-ingest"
import type { McpObserver } from "./mcp-discovery"
import type {
  McpAuthorizationServerWrite,
  McpDiscoveryRecordWrite,
  McpDiscoveryServerRow,
  McpDiscoveryStore,
} from "./mcp-discovery"

type ApprovalCounts = Record<McpToolApprovalState, number>

const EMPTY_COUNTS: ApprovalCounts = {
  pending: 0,
  approved: 0,
  blocked: 0,
  drifted: 0,
  pending_description_review: 0,
  withdrawn: 0,
}

async function loadServer(tenantId: string, serverId: string): Promise<McpDiscoveryServerRow | null> {
  const [row] = await db()
    .select({
      id: mcpServerTable.id,
      tenantId: mcpServerTable.tenantId,
      slug: mcpServerTable.slug,
      name: mcpServerTable.name,
      type: mcpServerTable.type,
      url: mcpServerTable.url,
      enabled: mcpServerTable.enabled,
      credentialMode: mcpServerTable.credentialMode,
      headersEnc: mcpServerTable.headersEnc,
      connectTimeoutMs: mcpServerTable.connectTimeoutMs,
    })
    .from(mcpServerTable)
    .where(and(eq(mcpServerTable.id, serverId), eq(mcpServerTable.tenantId, tenantId)))
    .limit(1)
  return row ?? null
}

async function loadHeaders(server: McpDiscoveryServerRow): Promise<Record<string, string>> {
  const stored = await readTenantField<Record<string, string>>(
    server.headersEnc,
    server.tenantId,
    {},
    "mcp_server.headers",
  )
  return normalizeMcpHeaders(stored)
}

async function loadExistingTools(tenantId: string, serverId: string): Promise<McpExistingToolRow[]> {
  const rows = await db()
    .select({
      id: mcpToolTable.id,
      toolName: mcpToolTable.toolName,
      definitionHash: mcpToolTable.definitionHash,
      descriptionHash: mcpToolTable.descriptionHash,
      approvedDefinitionHash: mcpToolTable.approvedDefinitionHash,
      approvalState: mcpToolTable.approvalState,
      removedAt: mcpToolTable.removedAt,
    })
    .from(mcpToolTable)
    .where(
      and(
        eq(mcpToolTable.tenantId, tenantId),
        eq(mcpToolTable.mcpServerId, serverId),
        eq(mcpToolTable.capabilityType, "tool"),
      ),
    )
  return rows
}

export async function resolveObserverUserId(observer: McpObserver): Promise<string | null> {
  const subject = callerMatcher(observer.userId, observer.subjectSpace)
  const byEmail = observer.email ? sql`lower(${userTable.email}) = lower(${observer.email})` : null
  const predicates = [subject, byEmail].filter((predicate): predicate is SQL => predicate !== null)
  if (predicates.length === 0) return null
  const [row] = await db()
    .select({ id: userTable.id })
    .from(userTable)
    .where(and(eq(userTable.tenantId, observer.tenantId), or(...predicates)))
    .limit(1)
  return row?.id ?? null
}

export async function findTenantUserId(tenantId: string, userId: string): Promise<string | null> {
  const [row] = await db()
    .select({ id: userTable.id })
    .from(userTable)
    .where(and(eq(userTable.tenantId, tenantId), eq(userTable.id, userId)))
    .limit(1)
  return row?.id ?? null
}

async function readApprovalCounts(tenantId: string, serverId: string): Promise<ApprovalCounts> {
  const rows = await db()
    .select({ approvalState: mcpToolTable.approvalState, total: sql<number>`count(*)::int` })
    .from(mcpToolTable)
    .where(
      and(eq(mcpToolTable.tenantId, tenantId), eq(mcpToolTable.mcpServerId, serverId), isNull(mcpToolTable.removedAt)),
    )
    .groupBy(mcpToolTable.approvalState)
  return rows.reduce<ApprovalCounts>(
    (counts, row) => ({ ...counts, [row.approvalState]: Number(row.total) }),
    EMPTY_COUNTS,
  )
}

async function applyToolPlan(input: {
  tenantId: string
  serverId: string
  plan: McpToolIngestPlan
  catalogueVersion: number
}): Promise<void> {
  const { plan, tenantId, serverId, catalogueVersion } = input

  await db().transaction(async (tx) => {
    for (const insert of plan.inserts) {
      await tx.insert(mcpToolTable).values({
        tenantId,
        mcpServerId: serverId,
        capabilityType: "tool",
        toolName: insert.toolName,
        wireName: insert.wireName,
        title: insert.title,
        descriptionRaw: insert.descriptionRaw,
        descriptionSanitised: insert.descriptionSanitised,
        inputSchema: insert.inputSchema,
        outputSchema: insert.outputSchema,
        readOnlyHint: insert.readOnlyHint,
        destructiveHint: insert.destructiveHint,
        idempotentHint: insert.idempotentHint,
        openWorldHint: insert.openWorldHint,
        requiresUserInteraction: insert.requiresUserInteraction,
        annotationsRaw: insert.annotationsRaw,
        definitionHash: insert.definitionHash,
        descriptionHash: insert.descriptionHash,
        approvedDefinitionHash: insert.approvedDefinitionHash,
        approvalState: insert.approvalState,
        discoverySource: insert.discoverySource,
        firstSeenAt: insert.firstSeenAt,
        lastSeenAt: insert.lastSeenAt,
        firstSeenCatalogueVersion: catalogueVersion,
      })
    }

    for (const update of plan.updates) {
      await tx
        .update(mcpToolTable)
        .set({
          wireName: update.wireName,
          title: update.title,
          descriptionRaw: update.descriptionRaw,
          descriptionSanitised: update.descriptionSanitised,
          inputSchema: update.inputSchema,
          outputSchema: update.outputSchema,
          readOnlyHint: update.readOnlyHint,
          destructiveHint: update.destructiveHint,
          idempotentHint: update.idempotentHint,
          openWorldHint: update.openWorldHint,
          requiresUserInteraction: update.requiresUserInteraction,
          annotationsRaw: update.annotationsRaw,
          definitionHash: update.definitionHash,
          descriptionHash: update.descriptionHash,
          ...(update.repinned ? { approvedDefinitionHash: update.approvedDefinitionHash } : {}),
          previousDefinitionHash: update.previousDefinitionHash,
          driftDetectedAt: update.driftDetectedAt,
          driftKind: update.driftKind,
          approvalState: update.approvalState,
          discoverySource: update.discoverySource,
          removedAt: null,
          lastSeenAt: update.lastSeenAt,
        })
        .where(and(eq(mcpToolTable.id, update.id), eq(mcpToolTable.tenantId, tenantId)))
    }

    const removedAt = plan.removals[0]?.removedAt
    if (removedAt) {
      await tx
        .update(mcpToolTable)
        .set({ removedAt })
        .where(
          and(
            eq(mcpToolTable.tenantId, tenantId),
            eq(mcpToolTable.mcpServerId, serverId),
            inArray(
              mcpToolTable.id,
              plan.removals.map((removal) => removal.id),
            ),
          ),
        )
    }
  })

  const [discovery] = await db()
    .select({ catalogueHash: mcpServerDiscoveryTable.catalogueHash })
    .from(mcpServerDiscoveryTable)
    .where(and(eq(mcpServerDiscoveryTable.tenantId, tenantId), eq(mcpServerDiscoveryTable.mcpServerId, serverId)))
    .limit(1)

  if (discovery?.catalogueHash) {
    await advanceTenantDefaultCataloguePin({
      tenantId,
      mcpServerId: serverId,
      catalogueHash: discovery.catalogueHash,
      catalogueVersion,
    })
  }

  const counts = await readApprovalCounts(tenantId, serverId)
  await db()
    .update(mcpServerDiscoveryTable)
    .set({
      toolCount: Object.values(counts).reduce((total, value) => total + value, 0),
      approvedToolCount: counts.approved,
      blockedToolCount: counts.blocked,
      pendingToolCount: counts.pending + counts.pending_description_review,
      driftedToolCount: counts.drifted,
    })
    .where(and(eq(mcpServerDiscoveryTable.tenantId, tenantId), eq(mcpServerDiscoveryTable.mcpServerId, serverId)))
}

async function upsertDiscoveryRecord(input: McpDiscoveryRecordWrite): Promise<{ catalogueVersion: number }> {
  const [existing] = await db()
    .select({
      catalogueVersion: mcpServerDiscoveryTable.catalogueVersion,
      consecutiveFailureCount: mcpServerDiscoveryTable.consecutiveFailureCount,
    })
    .from(mcpServerDiscoveryTable)
    .where(
      and(
        eq(mcpServerDiscoveryTable.tenantId, input.tenantId),
        eq(mcpServerDiscoveryTable.mcpServerId, input.mcpServerId),
      ),
    )
    .limit(1)

  const catalogueVersion = (existing?.catalogueVersion ?? 0) + (input.catalogueChanged ? 1 : 0)

  const schedule = nextMcpDiscoverySchedule({
    status: input.discoveryStatus,
    consecutiveFailureCount: existing?.consecutiveFailureCount ?? 0,
    now: input.now,
  })

  const mutable = {
    protocolVersion: input.protocolVersion,
    serverName: input.serverName,
    serverVersion: input.serverVersion,
    serverTitle: input.serverTitle,
    serverInstructions: input.serverInstructions,
    capabilityFlags: input.capabilityFlags,
    discoveryStatus: input.discoveryStatus,
    discoveryCredentialMode: input.discoveryCredentialMode,
    observedByUserId: input.observedByUserId,
    lastAttemptedAt: input.now,
    nextAttemptAt: schedule.nextAttemptAt,
    consecutiveFailureCount: schedule.consecutiveFailureCount,
    syncError: input.syncError,
    catalogueVersion,
    ...(input.catalogueHash === null ? {} : { catalogueHash: input.catalogueHash }),
    ...(input.synced ? { lastSyncedAt: input.now } : {}),
  }

  await db()
    .insert(mcpServerDiscoveryTable)
    .values({ tenantId: input.tenantId, mcpServerId: input.mcpServerId, ...mutable })
    .onConflictDoUpdate({
      target: [mcpServerDiscoveryTable.tenantId, mcpServerDiscoveryTable.mcpServerId],
      set: mutable,
    })

  return { catalogueVersion }
}

async function upsertAuthorizationServer(input: McpAuthorizationServerWrite): Promise<void> {
  const [existing] = await db()
    .select({ metadataHash: mcpAuthorizationServerTable.metadataHash })
    .from(mcpAuthorizationServerTable)
    .where(
      and(
        eq(mcpAuthorizationServerTable.tenantId, input.tenantId),
        eq(mcpAuthorizationServerTable.issuer, input.issuer),
      ),
    )
    .limit(1)

  const drifted = existing !== undefined && existing.metadataHash !== input.metadataHash

  const mutable = {
    authorizationEndpoint: input.authorizationEndpoint,
    tokenEndpoint: input.tokenEndpoint,
    revocationEndpoint: input.revocationEndpoint,
    registrationEndpoint: input.registrationEndpoint,
    jwksUri: input.jwksUri,
    scopesSupported: [...input.scopesSupported],
    codeChallengeMethodsSupported: [...input.codeChallengeMethodsSupported],
    issuerParameterSupported: input.issuerParameterSupported,
    cimdSupported: input.cimdSupported,
    idJagProfileSupported: input.idJagProfileSupported,
    discoverySource: input.discoverySource,
    pinnedOrigin: input.pinnedOrigin,
    prmMetadata: input.prmMetadata,
    asMetadata: input.asMetadata,
    metadataHash: input.metadataHash,
    fetchedAt: input.fetchedAt,
    ...(drifted ? { driftDetectedAt: input.fetchedAt } : {}),
  }

  await db()
    .insert(mcpAuthorizationServerTable)
    .values({ tenantId: input.tenantId, issuer: input.issuer, ...mutable })
    .onConflictDoUpdate({
      target: [mcpAuthorizationServerTable.tenantId, mcpAuthorizationServerTable.issuer],
      set: mutable,
    })
}

export function createMcpDiscoveryStore(): McpDiscoveryStore {
  return {
    loadServer,
    loadHeaders,
    loadExistingTools,
    resolveObserverUserId,
    findTenantUserId,
    applyToolPlan,
    upsertDiscoveryRecord,
    upsertAuthorizationServer,
  }
}
