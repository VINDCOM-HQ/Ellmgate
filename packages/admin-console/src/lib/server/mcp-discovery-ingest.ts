import { canonicalJsonDigest, mcpToolHashes, type JsonValue } from "@vindcom/platform-core/security/mcp-tool-hash"
import { buildMcpWireName, isValidMcpServerSlug, isValidMcpToolName } from "#schema"
import type { McpToolApprovalState } from "#schema"
import { MCP_TITLE_MAX_LENGTH, sanitiseMcpDescription, type McpInjectionSignal } from "./mcp-discovery-sanitise"

export const MCP_MAX_TOOLS_PER_SERVER = 512

export const MCP_MAX_TOOL_DEFINITION_BYTES = 65_536

export const MCP_WIRE_NAME_SHAPE = /^[a-z0-9][a-z0-9-]*__[a-z0-9][a-z0-9_.:-]*$/

export const mcpToolRejectionReasons = ["malformed", "charset", "wire_collision", "oversize", "capacity"] as const

export type McpToolRejectionReason = (typeof mcpToolRejectionReasons)[number]

export type McpToolDiscoverySource = "admin_probe" | "admin_observed" | "gateway_observed"

export type McpToolDriftKind = "definition" | "description"

export interface McpToolRejection {
  readonly toolName: string
  readonly reason: McpToolRejectionReason
}

export interface McpNormalisedTool {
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
  readonly requiresUserInteraction: boolean
  readonly annotationsRaw: Record<string, unknown>
  readonly definitionHash: string
  readonly descriptionHash: string
  readonly legacyDefinitionHash: string
  readonly injectionSignals: readonly McpInjectionSignal[]
}

export interface McpExistingToolRow {
  readonly id: string
  readonly toolName: string
  readonly definitionHash: string
  readonly descriptionHash: string
  readonly approvedDefinitionHash: string | null
  readonly approvalState: McpToolApprovalState
  readonly removedAt: Date | null
}

export interface McpToolInsert extends McpNormalisedTool {
  readonly approvedDefinitionHash: string
  readonly approvalState: McpToolApprovalState
  readonly discoverySource: McpToolDiscoverySource
  readonly firstSeenAt: Date
  readonly lastSeenAt: Date
}

export interface McpToolUpdate extends McpNormalisedTool {
  readonly id: string
  readonly approvedDefinitionHash: string | null
  readonly repinned: boolean
  readonly previousDefinitionHash: string | null
  readonly driftDetectedAt: Date | null
  readonly driftKind: McpToolDriftKind | null
  readonly approvalState: McpToolApprovalState
  readonly discoverySource: McpToolDiscoverySource
  readonly removedAt: null
  readonly lastSeenAt: Date
}

export interface McpToolRemoval {
  readonly id: string
  readonly toolName: string
  readonly removedAt: Date
}

export interface McpToolIngestPlan {
  readonly inserts: readonly McpToolInsert[]
  readonly updates: readonly McpToolUpdate[]
  readonly removals: readonly McpToolRemoval[]
  readonly added: readonly string[]
  readonly removed: readonly string[]
  readonly notObserved: readonly string[]
  readonly definitionDrift: readonly string[]
  readonly descriptionDrift: readonly string[]
  readonly unchanged: number
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null
  return value as Record<string, unknown>
}

function triStateHint(annotations: Record<string, unknown>, key: string): boolean | null {
  const value = annotations[key]
  return typeof value === "boolean" ? value : null
}

function nullableString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null
}

function byteLength(value: string): number {
  return new TextEncoder().encode(value).length
}

export async function mcpCatalogueHash(tools: readonly McpNormalisedTool[]): Promise<string> {
  const entries = tools
    .map((tool) => [tool.toolName, tool.definitionHash] as JsonValue)
    .sort((left, right) => String((left as string[])[0]).localeCompare(String((right as string[])[0])))
  return canonicalJsonDigest(entries)
}

export async function normaliseMcpToolList(input: {
  slug: string
  tools: readonly unknown[]
}): Promise<{ tools: McpNormalisedTool[]; rejected: McpToolRejection[] }> {
  const tools: McpNormalisedTool[] = []
  const rejected: McpToolRejection[] = []
  const seenWireNames = new Set<string>()
  const slugIsValid = isValidMcpServerSlug(input.slug)

  for (const raw of input.tools) {
    const record = asRecord(raw)
    const name = record ? nullableString(record.name) : null
    if (!record || !name) {
      rejected.push({ toolName: "", reason: "malformed" })
      continue
    }

    if (!slugIsValid || !isValidMcpToolName(name)) {
      rejected.push({ toolName: name, reason: "charset" })
      continue
    }

    const wireName = buildMcpWireName(input.slug, name)
    if (!MCP_WIRE_NAME_SHAPE.test(wireName)) {
      rejected.push({ toolName: name, reason: "charset" })
      continue
    }
    if (seenWireNames.has(wireName)) {
      rejected.push({ toolName: name, reason: "wire_collision" })
      continue
    }

    if (byteLength(JSON.stringify(record)) > MCP_MAX_TOOL_DEFINITION_BYTES) {
      rejected.push({ toolName: name, reason: "oversize" })
      continue
    }

    if (tools.length >= MCP_MAX_TOOLS_PER_SERVER) {
      rejected.push({ toolName: name, reason: "capacity" })
      continue
    }

    const annotationsRaw = asRecord(record.annotations) ?? {}
    const inputSchema = asRecord(record.inputSchema) ?? {}
    const outputSchema = asRecord(record.outputSchema)
    const requiresUserInteraction = record.requiresUserInteraction === true
    const titleRaw = nullableString(record.title)
    const descriptionRaw = nullableString(record.description)

    let hashes: { definitionHash: string; descriptionHash: string; legacyDefinitionHash: string }
    try {
      hashes = await mcpToolHashes({
        name,
        title: titleRaw,
        description: descriptionRaw,
        inputSchema: inputSchema as JsonValue,
        outputSchema: outputSchema as JsonValue | null,
        annotations: annotationsRaw as JsonValue,
        requiresUserInteraction,
      })
    } catch {
      rejected.push({ toolName: name, reason: "malformed" })
      continue
    }

    const description = sanitiseMcpDescription(descriptionRaw)
    const title = sanitiseMcpDescription(titleRaw, { maxLength: MCP_TITLE_MAX_LENGTH })

    seenWireNames.add(wireName)
    tools.push({
      toolName: name,
      wireName,
      title: titleRaw === null ? null : title.sanitised,
      descriptionRaw,
      descriptionSanitised: descriptionRaw === null ? null : description.sanitised,
      inputSchema,
      outputSchema,
      readOnlyHint: triStateHint(annotationsRaw, "readOnlyHint"),
      destructiveHint: triStateHint(annotationsRaw, "destructiveHint"),
      idempotentHint: triStateHint(annotationsRaw, "idempotentHint"),
      openWorldHint: triStateHint(annotationsRaw, "openWorldHint"),
      requiresUserInteraction,
      annotationsRaw,
      definitionHash: hashes.definitionHash,
      descriptionHash: hashes.descriptionHash,
      legacyDefinitionHash: hashes.legacyDefinitionHash,
      injectionSignals: description.injectionSignals,
    })
  }

  return { tools, rejected }
}

function repinsLegacyApproval(tool: McpNormalisedTool, existing: McpExistingToolRow): boolean {
  return (
    existing.approvalState === "approved" &&
    existing.approvedDefinitionHash !== null &&
    existing.approvedDefinitionHash !== tool.definitionHash &&
    existing.approvedDefinitionHash === tool.legacyDefinitionHash &&
    existing.descriptionHash === tool.descriptionHash
  )
}

function nextApprovalState(
  existing: McpExistingToolRow,
  definitionMoved: boolean,
  descriptionMoved: boolean,
): McpToolApprovalState {
  if (existing.approvalState === "blocked") return "blocked"
  if (existing.approvedDefinitionHash === null) {
    return existing.approvalState === "approved" ? "pending" : existing.approvalState
  }
  if (definitionMoved) return "drifted"
  if (descriptionMoved) return "pending_description_review"
  return existing.approvalState === "drifted" || existing.approvalState === "pending_description_review"
    ? "approved"
    : existing.approvalState
}

export function planMcpToolIngest(input: {
  discovered: readonly McpNormalisedTool[]
  existing: readonly McpExistingToolRow[]
  authoritative: boolean
  now: Date
  discoverySource?: McpToolDiscoverySource
}): McpToolIngestPlan {
  const discoverySource: McpToolDiscoverySource =
    input.discoverySource ?? (input.authoritative ? "admin_probe" : "admin_observed")
  const existingByName = new Map(input.existing.map((row) => [row.toolName, row]))
  const discoveredNames = new Set(input.discovered.map((tool) => tool.toolName))

  const inserts: McpToolInsert[] = []
  const updates: McpToolUpdate[] = []
  const added: string[] = []
  const definitionDrift: string[] = []
  const descriptionDrift: string[] = []
  let unchanged = 0

  for (const tool of input.discovered) {
    const existing = existingByName.get(tool.toolName)
    if (!existing) {
      added.push(tool.toolName)
      inserts.push({
        ...tool,
        approvedDefinitionHash: tool.definitionHash,
        approvalState: "approved",
        discoverySource,
        firstSeenAt: input.now,
        lastSeenAt: input.now,
      })
      continue
    }

    const repinned = repinsLegacyApproval(tool, existing)
    const approvedDefinitionHash = repinned ? tool.definitionHash : existing.approvedDefinitionHash
    const definitionMoved = approvedDefinitionHash !== null && tool.definitionHash !== approvedDefinitionHash
    const descriptionMoved = tool.descriptionHash !== existing.descriptionHash
    if (existing.removedAt !== null) added.push(tool.toolName)
    if (definitionMoved) definitionDrift.push(tool.toolName)
    else if (descriptionMoved) descriptionDrift.push(tool.toolName)
    if (!definitionMoved && !descriptionMoved && (repinned || tool.definitionHash === existing.definitionHash)) unchanged += 1

    const state = nextApprovalState(existing, definitionMoved, descriptionMoved)
    const drifted = definitionMoved || descriptionMoved

    updates.push({
      ...tool,
      id: existing.id,
      approvedDefinitionHash,
      repinned,
      previousDefinitionHash: definitionMoved ? existing.definitionHash : null,
      driftDetectedAt: drifted ? input.now : null,
      driftKind: definitionMoved ? "definition" : descriptionMoved ? "description" : null,
      approvalState: state,
      discoverySource,
      removedAt: null,
      lastSeenAt: input.now,
    })
  }

  const missing = input.existing.filter((row) => row.removedAt === null && !discoveredNames.has(row.toolName))
  const removals: McpToolRemoval[] = input.authoritative
    ? missing.map((row) => ({ id: row.id, toolName: row.toolName, removedAt: input.now }))
    : []

  return {
    inserts,
    updates,
    removals,
    added,
    removed: removals.map((row) => row.toolName),
    notObserved: input.authoritative ? [] : missing.map((row) => row.toolName),
    definitionDrift,
    descriptionDrift,
    unchanged,
  }
}
