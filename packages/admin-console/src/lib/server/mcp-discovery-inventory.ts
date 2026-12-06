import { and, eq, inArray, isNull, sql } from "drizzle-orm"
import { db } from "#db"
import { mcpServerDiscoveryTable, mcpServerTable, mcpToolTable } from "#schema"
import type { McpToolApprovalState, McpToolSeverity } from "#schema"

export type McpToolDecisionState = Extract<McpToolApprovalState, "approved" | "blocked" | "pending">

export interface McpToolInventoryRow {
  readonly id: string
  readonly capabilityType: string
  readonly toolName: string
  readonly wireName: string
  readonly title: string | null
  readonly descriptionRaw: string | null
  readonly descriptionSanitised: string | null
  readonly inputSchema: Record<string, unknown>
  readonly outputSchema: Record<string, unknown> | null
  readonly readOnlyHint: boolean | null
  readonly destructiveHint: boolean | null
  readonly idempotentHint: boolean | null
  readonly openWorldHint: boolean | null
  readonly severityOverride: McpToolSeverity | null
  readonly requiresUserInteraction: boolean
  readonly definitionHash: string
  readonly descriptionHash: string
  readonly approvedDefinitionHash: string | null
  readonly previousDefinitionHash: string | null
  readonly driftDetectedAt: Date | null
  readonly driftKind: string | null
  readonly shadowingSuspected: boolean
  readonly approvalState: McpToolApprovalState
  readonly discoverySource: string
  readonly firstSeenAt: Date
  readonly lastSeenAt: Date
  readonly removedAt: Date | null
}

export interface McpToolDecisionRow {
  readonly id: string
  readonly toolName: string
  readonly definitionHash: string
  readonly descriptionRaw: string | null
  readonly approvedDefinitionHash: string | null
  readonly approvalState: McpToolApprovalState
}

const INVENTORY_COLUMNS = {
  id: mcpToolTable.id,
  capabilityType: mcpToolTable.capabilityType,
  toolName: mcpToolTable.toolName,
  wireName: mcpToolTable.wireName,
  title: mcpToolTable.title,
  descriptionRaw: mcpToolTable.descriptionRaw,
  descriptionSanitised: mcpToolTable.descriptionSanitised,
  inputSchema: mcpToolTable.inputSchema,
  outputSchema: mcpToolTable.outputSchema,
  readOnlyHint: mcpToolTable.readOnlyHint,
  destructiveHint: mcpToolTable.destructiveHint,
  idempotentHint: mcpToolTable.idempotentHint,
  openWorldHint: mcpToolTable.openWorldHint,
  severityOverride: mcpToolTable.severityOverride,
  requiresUserInteraction: mcpToolTable.requiresUserInteraction,
  definitionHash: mcpToolTable.definitionHash,
  descriptionHash: mcpToolTable.descriptionHash,
  approvedDefinitionHash: mcpToolTable.approvedDefinitionHash,
  previousDefinitionHash: mcpToolTable.previousDefinitionHash,
  driftDetectedAt: mcpToolTable.driftDetectedAt,
  driftKind: mcpToolTable.driftKind,
  shadowingSuspected: mcpToolTable.shadowingSuspected,
  approvalState: mcpToolTable.approvalState,
  discoverySource: mcpToolTable.discoverySource,
  firstSeenAt: mcpToolTable.firstSeenAt,
  lastSeenAt: mcpToolTable.lastSeenAt,
  removedAt: mcpToolTable.removedAt,
}

const DECISION_COLUMNS = {
  id: mcpToolTable.id,
  toolName: mcpToolTable.toolName,
  definitionHash: mcpToolTable.definitionHash,
  descriptionRaw: mcpToolTable.descriptionRaw,
  approvedDefinitionHash: mcpToolTable.approvedDefinitionHash,
  approvalState: mcpToolTable.approvalState,
}

export async function readMcpDiscoveryRecord(
  tenantId: string,
  serverId: string,
): Promise<Record<string, unknown> | null> {
  const [row] = await db()
    .select()
    .from(mcpServerDiscoveryTable)
    .where(and(eq(mcpServerDiscoveryTable.tenantId, tenantId), eq(mcpServerDiscoveryTable.mcpServerId, serverId)))
    .limit(1)
  return row ?? null
}

export async function readMcpServerAnnotationTrust(input: { tenantId: string; serverId: string }): Promise<unknown> {
  const [row] = await db()
    .select({ annotationTrust: mcpServerTable.annotationTrust })
    .from(mcpServerTable)
    .where(and(eq(mcpServerTable.tenantId, input.tenantId), eq(mcpServerTable.id, input.serverId)))
    .limit(1)
  return row?.annotationTrust
}

export async function readMcpToolInventory(input: {
  tenantId: string
  serverId: string
  includeRemoved: boolean
  approvalState?: McpToolApprovalState
}): Promise<McpToolInventoryRow[]> {
  const predicates = [eq(mcpToolTable.tenantId, input.tenantId), eq(mcpToolTable.mcpServerId, input.serverId)]
  if (!input.includeRemoved) predicates.push(isNull(mcpToolTable.removedAt))
  if (input.approvalState) predicates.push(eq(mcpToolTable.approvalState, input.approvalState))

  return db()
    .select(INVENTORY_COLUMNS)
    .from(mcpToolTable)
    .where(and(...predicates))
    .orderBy(sql`${mcpToolTable.driftDetectedAt} DESC NULLS LAST`, mcpToolTable.toolName)
}

export async function loadMcpToolForDecision(input: {
  tenantId: string
  serverId: string
  toolId: string
}): Promise<McpToolDecisionRow | null> {
  const [row] = await db()
    .select(DECISION_COLUMNS)
    .from(mcpToolTable)
    .where(
      and(
        eq(mcpToolTable.tenantId, input.tenantId),
        eq(mcpToolTable.mcpServerId, input.serverId),
        eq(mcpToolTable.id, input.toolId),
      ),
    )
    .limit(1)
  return row ?? null
}

export async function loadMcpToolsForDecision(input: {
  tenantId: string
  serverId: string
  toolIds: readonly string[]
}): Promise<McpToolDecisionRow[]> {
  if (input.toolIds.length === 0) return []
  return db()
    .select(DECISION_COLUMNS)
    .from(mcpToolTable)
    .where(
      and(
        eq(mcpToolTable.tenantId, input.tenantId),
        eq(mcpToolTable.mcpServerId, input.serverId),
        inArray(mcpToolTable.id, [...input.toolIds]),
      ),
    )
}

function decisionUpdate(input: {
  state: McpToolDecisionState
  definitionHash: string | null
  approvedBy: string | null
  clearDrift: boolean
  now: Date
}): Record<string, unknown> {
  const cleared = input.clearDrift ? { driftDetectedAt: null, driftKind: null } : {}
  if (input.state === "approved") {
    return {
      ...cleared,
      approvalState: "approved",
      approvedDefinitionHash: input.definitionHash,
      approvedAt: input.now,
      ...(input.approvedBy ? { approvedBy: input.approvedBy } : {}),
    }
  }
  if (input.state === "blocked") {
    return { approvalState: "blocked", approvedDefinitionHash: null, approvedAt: null }
  }
  return { ...cleared, approvalState: "pending", approvedDefinitionHash: null, approvedAt: null }
}

export async function applyMcpToolDecision(input: {
  tenantId: string
  serverId: string
  toolId: string
  state: McpToolDecisionState
  definitionHash: string | null
  approvedBy: string | null
  clearDrift: boolean
  now: Date
}): Promise<number> {
  const updated = await db()
    .update(mcpToolTable)
    .set(decisionUpdate(input))
    .where(
      and(
        eq(mcpToolTable.tenantId, input.tenantId),
        eq(mcpToolTable.mcpServerId, input.serverId),
        eq(mcpToolTable.id, input.toolId),
        input.state === "approved" && input.definitionHash
          ? eq(mcpToolTable.definitionHash, input.definitionHash)
          : sql`true`,
      ),
    )
    .returning({ id: mcpToolTable.id })
  return updated.length
}

export interface McpToolBulkDecision {
  readonly toolId: string
  readonly state: McpToolDecisionState
  readonly definitionHash: string
}

export async function applyMcpToolDecisions(input: {
  tenantId: string
  serverId: string
  decisions: readonly McpToolBulkDecision[]
  approvedBy: string | null
  now: Date
}): Promise<string[]> {
  const applied: string[] = []
  await db().transaction(async (tx) => {
    for (const decision of input.decisions) {
      const updated = await tx
        .update(mcpToolTable)
        .set(
          decisionUpdate({
            state: decision.state,
            definitionHash: decision.definitionHash,
            approvedBy: input.approvedBy,
            clearDrift: true,
            now: input.now,
          }),
        )
        .where(
          and(
            eq(mcpToolTable.tenantId, input.tenantId),
            eq(mcpToolTable.mcpServerId, input.serverId),
            eq(mcpToolTable.id, decision.toolId),
            decision.state === "approved" ? eq(mcpToolTable.definitionHash, decision.definitionHash) : sql`true`,
          ),
        )
        .returning({ id: mcpToolTable.id })
      if (updated.length > 0) applied.push(decision.toolId)
    }
  })
  return applied
}
