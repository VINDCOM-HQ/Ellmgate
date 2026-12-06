import { z } from "zod"
import { requireAuth, requireRole } from "#lib/server/auth.ts"
import { ApiError, handleError, parseInput } from "#lib/server/api-utils.ts"
import { pageResponse, paginate } from "#lib/server/paginate.ts"
import { Page } from "@vindcom/platform-core/http/page"
import { mcpToolApprovalStates } from "#schema"
import {
  readMcpServerAnnotationTrust,
  readMcpToolInventory,
  type McpToolInventoryRow,
} from "#lib/server/mcp-discovery-inventory.ts"
import {
  parseMcpAnnotationTrust,
  resolveMcpToolSeverity,
  type McpAnnotationTrust,
} from "@vindcom/platform-core/schemas/mcp-tool-severity"
import { mcpDescriptionInjectionSignals } from "#lib/server/mcp-discovery-sanitise.ts"
import { decideMcpTools } from "#lib/server/mcp-tool-decisions-http.ts"
import type { RequestHandler } from "./$types"
import { validationError } from "@vindcom/platform-core/http/api-error"

const MCP_TOOLS_DEFAULT_LIMIT = 200
const MCP_TOOLS_MAX_LIMIT = 500
const LATEST_INSTANT_MS = 8_640_000_000_000_000
const SORTED_NAME_CHARS = 256

const querySchema = z.strictObject({
  includeRemoved: z.enum(["true", "false"]).optional(),
  approvalState: z.enum(mcpToolApprovalStates).optional(),
  ...Page.queryShape({ defaultLimit: MCP_TOOLS_DEFAULT_LIMIT, maxLimit: MCP_TOOLS_MAX_LIMIT }),
})

function driftRank(row: McpToolInventoryRow): string {
  if (!row.driftDetectedAt) return "1"
  return `0${String(LATEST_INSTANT_MS - row.driftDetectedAt.getTime()).padStart(16, "0")}`
}

function toolOrderKey(row: McpToolInventoryRow): [string, string] {
  return [`${driftRank(row)}|${row.toolName.slice(0, SORTED_NAME_CHARS)}`, row.id]
}

function requireUuid(value: string | undefined, label: string): string {
  const parsed = z.uuid().safeParse(value)
  if (!parsed.success) throw validationError(label, "Must be a UUID")
  return parsed.data
}

async function callerIsAdmin(request: Request): Promise<boolean> {
  try {
    await requireRole(request, ["manage_ai", "view_configuration"])
    return true
  } catch (error) {
    if (error instanceof ApiError && error.status === 403) return false
    throw error
  }
}

function present(row: McpToolInventoryRow, includeRaw: boolean, trust: McpAnnotationTrust): Record<string, unknown> {
  const effective = resolveMcpToolSeverity(row, trust)
  return {
    id: row.id,
    capabilityType: row.capabilityType,
    toolName: row.toolName,
    wireName: row.wireName,
    title: row.title,
    description: row.descriptionSanitised,
    ...(includeRaw ? { descriptionRaw: row.descriptionRaw } : {}),
    injectionSignals: mcpDescriptionInjectionSignals(row.descriptionRaw),
    inputSchema: row.inputSchema,
    outputSchema: row.outputSchema,
    annotations: {
      readOnlyHint: row.readOnlyHint,
      destructiveHint: row.destructiveHint,
      idempotentHint: row.idempotentHint,
      openWorldHint: row.openWorldHint,
    },
    annotationTrust: trust,
    severity: { level: effective.severity, reason: effective.reason },
    requiresUserInteraction: row.requiresUserInteraction,
    definitionHash: row.definitionHash,
    descriptionHash: row.descriptionHash,
    approvedDefinitionHash: row.approvedDefinitionHash,
    previousDefinitionHash: row.previousDefinitionHash,
    driftKind: row.driftKind,
    driftDetectedAt: row.driftDetectedAt,
    shadowingSuspected: row.shadowingSuspected,
    approvalState: row.approvalState,
    discoverySource: row.discoverySource,
    firstSeenAt: row.firstSeenAt,
    lastSeenAt: row.lastSeenAt,
    removedAt: row.removedAt,
  }
}

export const GET: RequestHandler = async ({ request, params, url }) => {
  try {
    const auth = await requireAuth(request)
    const serverId = requireUuid(params.id, "id")

    const query = parseInput(querySchema, Object.fromEntries(url.searchParams))
    const includeRemoved = query.includeRemoved === "true"

    const trust = parseMcpAnnotationTrust(await readMcpServerAnnotationTrust({ tenantId: auth.tenantId, serverId }))
    const rows = await readMcpToolInventory({
      tenantId: auth.tenantId,
      serverId,
      includeRemoved,
      ...(query.approvalState ? { approvalState: query.approvalState } : {}),
    })
    const page = paginate(rows, query, {
      kind: `mcp-tools:${includeRemoved ? "all" : "live"}:${query.approvalState ?? "any"}`,
      key: toolOrderKey,
    })

    const includeRaw = await callerIsAdmin(request)
    return pageResponse({ data: page.data.map((row) => present(row, includeRaw, trust)), nextCursor: page.nextCursor })
  } catch (e) {
    return handleError(e)
  }
}

export const PATCH: RequestHandler = ({ request, params }) => decideMcpTools(request, params.id)
