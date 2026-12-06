import { z } from "zod"
import { and, desc, eq, gt, inArray, sql, type SQL } from "drizzle-orm"
import { Page } from "@vindcom/platform-core/http/page"
import { McpToolCallCapture } from "@vindcom/platform-core/schemas/mcp-tool-call-capture"
import { ObservabilityRetention } from "@vindcom/platform-core/schemas/observability-retention"
import { withTenantDbTransaction, type Database } from "#db"
import { mcpServerTable, mcpToolCallCaptureTable } from "#schema"
import { decodePageCursor, invalidCursor, keysetPage, microsecondInstant } from "#lib/server/paginate.ts"
import { encryptTenantField, readTenantField } from "#lib/server/secret-fields.ts"
import { loadRetentionPolicy } from "#lib/server/observability-retention-policy.ts"
import { logger } from "#lib/server/server-logger.ts"

const DAY_MS = 86_400_000

export const MCP_TOOL_CALL_CAPTURE_DEFAULT_RETENTION_DAYS = ObservabilityRetention.DEFAULTS.traceSpanDays
export const MCP_TOOL_CALLS_DEFAULT_PAGE_SIZE = 25
export const MCP_TOOL_CALLS_MAX_PAGE_SIZE = 100

export type McpToolCallWriter = Pick<Database, "insert" | "select">
export type McpToolCallReader = Pick<Database, "select">

export interface SealedPayloads {
  readonly arguments?: string
  readonly result?: string
}

export interface McpToolCallView {
  readonly id: string
  readonly occurredAt: string
  readonly toolName: string
  readonly wireName: string
  readonly surface: string
  readonly userId: string
  readonly integrationKeyId: string | null
  readonly requestId: string | null
  readonly sessionId: string | null
  readonly outcome: string
  readonly isError: boolean
  readonly durationMs: number
  readonly payloadsWithheld: boolean
  readonly arguments: string | null
  readonly result: string | null
  readonly argumentsTruncated: boolean
  readonly resultTruncated: boolean
}

export const McpToolCallsQuery = z.strictObject({
  ...Page.queryShape({
    defaultLimit: MCP_TOOL_CALLS_DEFAULT_PAGE_SIZE,
    maxLimit: MCP_TOOL_CALLS_MAX_PAGE_SIZE,
  }),
})
export type McpToolCallsQuery = z.infer<typeof McpToolCallsQuery>

export function captureRetentionExpiry(occurredAt: Date, retentionDays: number): Date {
  return new Date(occurredAt.getTime() + retentionDays * DAY_MS)
}

export function payloadsToSeal(call: McpToolCallCapture.Call): SealedPayloads | null {
  if (call.payloadsWithheld) return null
  if (call.arguments === undefined && call.result === undefined) return null
  return {
    ...(call.arguments === undefined ? {} : { arguments: call.arguments }),
    ...(call.result === undefined ? {} : { result: call.result }),
  }
}

export function captureRow(
  tenantId: string,
  call: McpToolCallCapture.Call,
  payloadEnc: string | null,
  retentionDays: number,
) {
  const occurredAt = new Date(call.occurredAt)
  return {
    tenantId,
    mcpServerId: call.mcpServerId,
    occurredAt,
    retentionExpiresAt: captureRetentionExpiry(occurredAt, retentionDays),
    toolName: call.toolName,
    wireName: call.wireName,
    surface: call.surface,
    userId: call.userId,
    integrationKeyId: call.integrationKeyId ?? null,
    requestId: call.requestId ?? null,
    sessionId: call.sessionId ?? null,
    outcome: call.outcome,
    isError: call.isError,
    durationMs: call.durationMs,
    payloadsWithheld: call.payloadsWithheld || payloadEnc === null,
    argumentsTruncated: call.argumentsTruncated,
    resultTruncated: call.resultTruncated,
    payloadEnc,
  }
}

export async function captureRetentionDays(tenantId: string): Promise<number> {
  try {
    return (await loadRetentionPolicy(tenantId)).policy.traceSpanDays
  } catch {
    logger.warn("mcp tool call capture retention policy unreadable; using the default window")
    return MCP_TOOL_CALL_CAPTURE_DEFAULT_RETENTION_DAYS
  }
}

export async function capturingServerIds(
  reader: McpToolCallReader,
  tenantId: string,
  serverIds: readonly string[],
): Promise<Set<string>> {
  if (serverIds.length === 0) return new Set()
  const rows = await reader
    .select({ id: mcpServerTable.id, capturePayloads: mcpServerTable.capturePayloads })
    .from(mcpServerTable)
    .where(and(eq(mcpServerTable.tenantId, tenantId), inArray(mcpServerTable.id, [...new Set(serverIds)])))
  return new Set(rows.filter((row) => row.capturePayloads === true).map((row) => row.id))
}

async function sealPayloads(call: McpToolCallCapture.Call, tenantId: string): Promise<string | null> {
  const payloads = payloadsToSeal(call)
  if (!payloads) return null
  return encryptTenantField({ ...payloads }, tenantId, "mcp_tool_call_capture.payload")
}

export async function insertMcpToolCallCaptures(
  writer: McpToolCallWriter,
  tenantId: string,
  calls: readonly McpToolCallCapture.Call[],
  retentionDays: number,
): Promise<number> {
  const capturing = await capturingServerIds(
    writer,
    tenantId,
    calls.map((call) => call.mcpServerId),
  )
  const kept = calls.filter((call) => capturing.has(call.mcpServerId))
  if (kept.length === 0) return 0
  const rows = await Promise.all(
    kept.map(async (call) => captureRow(tenantId, call, await sealPayloads(call, tenantId), retentionDays)),
  )
  await writer.insert(mcpToolCallCaptureTable).values(rows)
  return rows.length
}

export async function recordMcpToolCalls(tenantId: string, calls: readonly McpToolCallCapture.Call[]): Promise<number> {
  if (calls.length === 0) return 0
  const retentionDays = await captureRetentionDays(tenantId)
  return withTenantDbTransaction(tenantId, async (tx) => insertMcpToolCallCaptures(tx, tenantId, calls, retentionDays))
}

const positionSql = sql<string>`to_char(${mcpToolCallCaptureTable.occurredAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`

function pageKind(serverId: string): string {
  return `mcp-tool-calls:${serverId}`
}

function olderThan(cursor: string | undefined, kind: string): SQL | undefined {
  if (cursor === undefined) return undefined
  const [position, id] = decodePageCursor(cursor, kind)
  const at = microsecondInstant(position)
  const parsedId = z.uuid().safeParse(id)
  if (!parsedId.success) throw invalidCursor()
  return sql`(${mcpToolCallCaptureTable.occurredAt}, ${mcpToolCallCaptureTable.id}) < (${at}::timestamptz, ${parsedId.data}::uuid)`
}

const PayloadsSchema = z.strictObject({
  arguments: z.string().optional(),
  result: z.string().optional(),
})

async function openPayloads(payloadEnc: string | null, tenantId: string): Promise<SealedPayloads | null> {
  if (!payloadEnc) return null
  try {
    const parsed = PayloadsSchema.safeParse(
      await readTenantField<unknown>(payloadEnc, tenantId, null, "mcp_tool_call_capture.payload"),
    )
    return parsed.success ? parsed.data : null
  } catch {
    logger.warn("captured mcp tool call payload could not be opened")
    return null
  }
}

export async function selectMcpToolCallsPage(
  reader: McpToolCallReader,
  tenantId: string,
  serverId: string,
  query: McpToolCallsQuery,
  now: Date,
): Promise<Page.List<McpToolCallView>> {
  const kind = pageKind(serverId)
  const table = mcpToolCallCaptureTable
  const rows = await reader
    .select({
      id: table.id,
      occurredAt: table.occurredAt,
      position: positionSql,
      toolName: table.toolName,
      wireName: table.wireName,
      surface: table.surface,
      userId: table.userId,
      integrationKeyId: table.integrationKeyId,
      requestId: table.requestId,
      sessionId: table.sessionId,
      outcome: table.outcome,
      isError: table.isError,
      durationMs: table.durationMs,
      payloadsWithheld: table.payloadsWithheld,
      argumentsTruncated: table.argumentsTruncated,
      resultTruncated: table.resultTruncated,
      payloadEnc: table.payloadEnc,
    })
    .from(table)
    .where(
      and(
        eq(table.tenantId, tenantId),
        eq(table.mcpServerId, serverId),
        gt(table.retentionExpiresAt, now),
        olderThan(query.cursor, kind),
      ),
    )
    .orderBy(desc(table.occurredAt), desc(table.id))
    .limit(query.limit + 1)
  const page = keysetPage(rows, query.limit, { kind, key: (row) => [row.position, row.id] })
  const data = await Promise.all(
    page.data.map(async ({ position: _position, payloadEnc, ...row }) => {
      const payloads = row.payloadsWithheld ? null : await openPayloads(payloadEnc, tenantId)
      return {
        ...row,
        occurredAt: row.occurredAt.toISOString(),
        arguments: payloads?.arguments ?? null,
        result: payloads?.result ?? null,
      }
    }),
  )
  return { data, nextCursor: page.nextCursor }
}

export async function listMcpToolCalls(
  tenantId: string,
  serverId: string,
  query: McpToolCallsQuery,
  now: Date = new Date(),
): Promise<Page.List<McpToolCallView>> {
  return withTenantDbTransaction(tenantId, async (tx) => selectMcpToolCallsPage(tx, tenantId, serverId, query, now))
}
