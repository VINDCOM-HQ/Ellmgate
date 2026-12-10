import { nowMs } from "@vindcom/admin-console-core/clock"
import { and, desc, eq, gte, lt } from "drizzle-orm"
import { db } from "#db"
import { applicationLogTable, auditTrailTable } from "#schema"
import { siemBatchId } from "@vindcom/platform-core/schemas/siem-record"
import { loadSiemExportEngine } from "./enterprise-loader"
import { siemChangeValues } from "./siem-console-change"
import { siemNdjson } from "./siem-delivery"
import { siemExportDestination, type SiemExportDestination } from "./siem-signing-secret"
import { ApiError } from "#lib/server/api-utils.ts"
import { validationError } from "@vindcom/platform-core/http/api-error"

const MANUAL_EXPORT_MAX_ROWS = 5000
const MANUAL_EXPORT_MAX_BYTES = 5 * 1024 * 1024
const DEFAULT_WINDOW_MS = 24 * 60 * 60_000
const MAX_WINDOW_MS = 7 * 24 * 60 * 60_000

export interface ManualSiemExportConfig {
  readonly tenantId: string
  readonly includeAudit: boolean
  readonly includeLogs: boolean
  readonly since?: Date
  readonly until?: Date
}

export interface ManualSiemExportResult {
  readonly exportedLines: number
  readonly batchId: string | null
}

export interface SignedSiemPayload extends SiemExportDestination {
  readonly payload: string
}

function exportWindow(config: ManualSiemExportConfig): { since: Date; until: Date } {
  const until = config.until ?? new Date(nowMs())
  const since = config.since ?? new Date(until.getTime() - DEFAULT_WINDOW_MS)
  const valid =
    Number.isFinite(since.getTime()) &&
    Number.isFinite(until.getTime()) &&
    since < until &&
    until.getTime() - since.getTime() <= MAX_WINDOW_MS
  if (!valid) throw validationError("until", "Export time range must be increasing and no longer than seven days")
  return { since, until }
}

async function selectAudit(tenantId: string, since: Date, until: Date) {
  return db()
    .select()
    .from(auditTrailTable)
    .where(
      and(
        eq(auditTrailTable.tenantId, tenantId),
        gte(auditTrailTable.createdAt, since),
        lt(auditTrailTable.createdAt, until),
      ),
    )
    .orderBy(desc(auditTrailTable.createdAt))
    .limit(MANUAL_EXPORT_MAX_ROWS + 1)
}

async function selectLogs(tenantId: string, since: Date, until: Date) {
  return db()
    .select()
    .from(applicationLogTable)
    .where(
      and(
        eq(applicationLogTable.tenantId, tenantId),
        gte(applicationLogTable.timestamp, since),
        lt(applicationLogTable.timestamp, until),
      ),
    )
    .orderBy(desc(applicationLogTable.timestamp))
    .limit(MANUAL_EXPORT_MAX_ROWS + 1)
}

async function boundedPayload(config: ManualSiemExportConfig): Promise<{ payload: string; lines: number }> {
  const { since, until } = exportWindow(config)
  const auditRows = config.includeAudit ? await selectAudit(config.tenantId, since, until) : []
  const logRows = config.includeLogs ? await selectLogs(config.tenantId, since, until) : []
  if (auditRows.length + logRows.length > MANUAL_EXPORT_MAX_ROWS) {
    throw new ApiError(413, "Export exceeds 5000 records; choose a narrower time range")
  }
  const payload = siemNdjson(auditRows, logRows, await siemChangeValues(config.tenantId, auditRows))
  if (Buffer.byteLength(payload, "utf8") > MANUAL_EXPORT_MAX_BYTES) {
    throw new ApiError(413, "Export exceeds 5 MiB; choose a narrower time range")
  }
  return { payload, lines: auditRows.length + logRows.length }
}

export async function deliverSignedSiemPayload(delivery: SignedSiemPayload): Promise<string> {
  const engine = await loadSiemExportEngine()
  const batchId = await siemBatchId(delivery.payload)
  await engine.postSiemExportWebhook({ ...delivery, batchId })
  return batchId
}

export async function runManualSiemExport(config: ManualSiemExportConfig): Promise<ManualSiemExportResult> {
  await loadSiemExportEngine()
  exportWindow(config)
  const destination = await siemExportDestination(config.tenantId)
  const { payload, lines } = await boundedPayload(config)
  if (lines === 0) return { exportedLines: 0, batchId: null }
  const batchId = await deliverSignedSiemPayload({ ...destination, payload })
  return { exportedLines: lines, batchId }
}
