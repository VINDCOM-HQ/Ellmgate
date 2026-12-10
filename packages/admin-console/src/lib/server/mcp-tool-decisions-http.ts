import { z } from "zod"
import { requireRole, validateCsrf } from "#lib/server/auth.ts"
import { recordConsoleChange } from "#lib/server/console-change.ts"
import { handleError, parseBody } from "#lib/server/api-utils.ts"
import {
  applyMcpToolDecisions,
  loadMcpToolsForDecision,
  type McpToolBulkDecision,
  type McpToolDecisionRow,
} from "#lib/server/mcp-discovery-inventory.ts"
import { resolveObserverUserId } from "#lib/server/mcp-discovery-store.ts"
import { mcpDescriptionRequiresIndividualReview } from "#lib/server/mcp-discovery-sanitise.ts"
import { validationError } from "@vindcom/platform-core/http/api-error"

const NO_STORE = { "Cache-Control": "no-store" }

const MAX_BULK_TOOLS = 512

const DECISION_FIELDS = ["state", "definitionHash", "approvedBy"] as const

const definitionHashSchema = z.string().regex(/^[a-f0-9]{64}$/, "definitionHash must be 64 lower-case hex characters")

const bulkSchema = z.strictObject({
  tools: z
    .array(
      z.strictObject({
        id: z.uuid(),
        definitionHash: definitionHashSchema,
        state: z.enum(["approved", "blocked", "pending"]),
      }),
    )
    .min(1)
    .max(MAX_BULK_TOOLS)
    .refine((rows) => new Set(rows.map((row) => row.id)).size === rows.length, "Each tool may appear at most once"),
})

type BulkRejectionReason = "not_found" | "hash_mismatch" | "description_requires_individual_review"

interface BulkRejection {
  readonly id: string
  readonly reason: BulkRejectionReason
}

function requireUuid(value: string | undefined, label: string): string {
  const parsed = z.uuid().safeParse(value)
  if (!parsed.success) throw validationError(label, "Must be a UUID")
  return parsed.data
}

function classify(
  row: { id: string; definitionHash: string; state: "approved" | "blocked" | "pending" },
  stored: McpToolDecisionRow | undefined,
): BulkRejectionReason | null {
  if (!stored) return "not_found"
  if (row.state !== "approved") return null
  if (stored.definitionHash !== row.definitionHash) return "hash_mismatch"
  if (mcpDescriptionRequiresIndividualReview(stored.descriptionRaw)) {
    return "description_requires_individual_review"
  }
  return null
}

export async function decideMcpTools(request: Request, serverIdParam: string | undefined): Promise<Response> {
  try {
    const auth = await requireRole(request, "manage_ai")
    if (auth.session) validateCsrf(request, auth.session)

    const serverId = requireUuid(serverIdParam, "id")
    const body = await parseBody(request, bulkSchema)

    const stored = await loadMcpToolsForDecision({
      tenantId: auth.tenantId,
      serverId,
      toolIds: body.tools.map((row) => row.id),
    })
    const storedById = new Map(stored.map((row) => [row.id, row]))

    const decisions: McpToolBulkDecision[] = []
    const rejected: BulkRejection[] = []

    for (const row of body.tools) {
      const reason = classify(row, storedById.get(row.id))
      if (reason) {
        rejected.push({ id: row.id, reason })
        continue
      }
      decisions.push({ toolId: row.id, state: row.state, definitionHash: row.definitionHash })
    }

    const applied =
      decisions.length > 0
        ? await applyMcpToolDecisions({
            tenantId: auth.tenantId,
            serverId,
            decisions,
            approvedBy: await resolveObserverUserId(auth),
            now: new Date(),
          })
        : []

    await recordConsoleChange(auth, request, 200, {
      fields: applied.length > 0 ? DECISION_FIELDS : [],
      details: {
        operation: "mcp.tools.bulk",
        mcpServerId: serverId,
        requested: body.tools.length,
        applied: applied.length,
        rejected: rejected.length,
        rejections: rejected,
        states: decisions.map((decision) => ({ id: decision.toolId, state: decision.state })),
      },
    })

    return Response.json({ data: { applied, rejected } }, { headers: NO_STORE })
  } catch (e) {
    return handleError(e)
  }
}
