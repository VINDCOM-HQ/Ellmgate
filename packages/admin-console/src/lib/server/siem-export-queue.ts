import { sqlNow } from "@vindcom/admin-console-core/sql-clock"
import { nowMs } from "@vindcom/admin-console-core/clock"
import { createHash } from "node:crypto"
import { and, asc, eq, sql } from "drizzle-orm"
import { withTenantDbTransaction } from "#db"
import { applicationLogTable, auditTrailTable } from "#schema"
import { siemChangeValues } from "./siem-console-change"
import { buildSiemBatch } from "./siem-delivery"
import { deliverSignedSiemPayload, type SignedSiemPayload } from "./siem-export"

export type SiemBatchDeliveryConfig = {
  readonly tenantId: string
  readonly webhookUrl: string
  readonly signingSecret: string
  readonly includeLogs: boolean
  readonly intervalMs?: number
}

export async function deliverSiemBatch(
  config: SiemBatchDeliveryConfig,
  deliver: (delivery: SignedSiemPayload) => Promise<string> = deliverSignedSiemPayload,
) {
  const destination = createHash("sha256").update(config.webhookUrl).digest("hex")
  await withTenantDbTransaction(config.tenantId, async (tx) => {
    await tx.execute(sql`INSERT INTO siem_export_state(tenant_id, destination, include_logs)
      VALUES (${config.tenantId}, ${destination}, ${config.includeLogs}) ON CONFLICT DO NOTHING`)
  })
  return withTenantDbTransaction(config.tenantId, async (tx) => {
    const state = await tx.execute<{ last_success_at: Date | string | null }>(sql`
      SELECT last_success_at FROM siem_export_state WHERE tenant_id = ${config.tenantId} AND destination = ${destination}
      FOR UPDATE SKIP LOCKED`)
    if (!state[0]) return { delivered: 0, pending: true }
    await tx.execute(
      sql`UPDATE siem_export_state SET include_logs = ${config.includeLogs} WHERE tenant_id = ${config.tenantId} AND destination = ${destination}`,
    )
    const last = state[0].last_success_at
    if (last && nowMs() - new Date(last).getTime() < (config.intervalMs ?? 0)) return { delivered: 0, pending: false }
    const audit = await tx
      .select()
      .from(auditTrailTable)
      .where(
        and(
          eq(auditTrailTable.tenantId, config.tenantId),
          sql`${auditTrailTable.id} NOT IN (SELECT a.audit_id FROM siem_export_ack a WHERE a.tenant_id = ${config.tenantId} AND a.destination = ${destination} AND a.audit_id IS NOT NULL)`,
        ),
      )
      .orderBy(asc(auditTrailTable.createdAt), asc(auditTrailTable.id))
      .limit(100)
    const logs = config.includeLogs
      ? await tx
          .select()
          .from(applicationLogTable)
          .where(
            and(
              eq(applicationLogTable.tenantId, config.tenantId),
              sql`${applicationLogTable.id} NOT IN (SELECT a.log_id FROM siem_export_ack a WHERE a.tenant_id = ${config.tenantId} AND a.destination = ${destination} AND a.log_id IS NOT NULL)`,
            ),
          )
          .orderBy(asc(applicationLogTable.createdAt), asc(applicationLogTable.id))
          .limit(100)
      : []
    const batch = buildSiemBatch(audit, logs, await siemChangeValues(config.tenantId, audit))
    const count = batch.auditIds.length + batch.logIds.length
    if (count) {
      await deliver({ webhookUrl: config.webhookUrl, signingSecret: config.signingSecret, payload: batch.payload })
      for (const [kind, ids] of [
        ["audit_id", batch.auditIds],
        ["log_id", batch.logIds],
      ] as const) {
        if (!ids.length) continue
        const values = ids.map((id) => sql`(${config.tenantId}, ${destination}, ${id})`)
        await tx.execute(
          sql`INSERT INTO siem_export_ack(tenant_id, destination, ${sql.identifier(kind)}) VALUES ${sql.join(values, sql`, `)} ON CONFLICT DO NOTHING`,
        )
      }
    }
    const pending = audit.length === 100 || logs.length === 100 || count < audit.length + logs.length
    if (!pending)
      await tx.execute(
        sql`UPDATE siem_export_state SET last_success_at = ${sqlNow()} WHERE tenant_id = ${config.tenantId} AND destination = ${destination}`,
      )
    return { delivered: count, pending }
  })
}

export async function siemExportHealth(tenantId: string) {
  return withTenantDbTransaction(tenantId, async (tx) => {
    const rows = await tx.execute<{ retention_lost: string; pending: string; oldest: string | null }>(sql`
      WITH states AS MATERIALIZED (
        SELECT destination, include_logs, retention_lost_count FROM siem_export_state WHERE tenant_id = ${tenantId}
      ), active_states AS MATERIALIZED (
        SELECT s.destination, config.allow_operational_log_export AS include_logs
        FROM states s JOIN security_config config ON config.tenant_id = ${tenantId}
          AND config.siem_export_enabled
          AND s.destination = encode(sha256(convert_to(config.siem_export_webhook_url, 'UTF8')), 'hex')
      ), acknowledgements AS MATERIALIZED (
        SELECT destination, audit_id, log_id FROM siem_export_ack WHERE tenant_id = ${tenantId}
      ), audits AS MATERIALIZED (
        SELECT id, created_at FROM audit_trail WHERE tenant_id = ${tenantId}
      ), logs AS MATERIALIZED (
        SELECT id, created_at FROM application_log WHERE tenant_id = ${tenantId}
      ), pending_rows AS (
        SELECT a.created_at FROM active_states s CROSS JOIN audits a
        LEFT JOIN acknowledgements ack ON ack.destination = s.destination AND ack.audit_id = a.id
        WHERE ack.audit_id IS NULL
        UNION ALL
        SELECT l.created_at FROM active_states s JOIN logs l ON s.include_logs
        LEFT JOIN acknowledgements ack ON ack.destination = s.destination AND ack.log_id = l.id
        WHERE ack.log_id IS NULL
      )
      SELECT (SELECT COALESCE(sum(retention_lost_count), 0)::text FROM states) AS retention_lost,
        count(*)::text AS pending, min(created_at)::text AS oldest FROM pending_rows`)
    return {
      pending: Number(rows[0]?.pending ?? 0),
      retentionLost: Number(rows[0]?.retention_lost ?? 0),
      oldestPendingAt: rows[0]?.oldest ?? null,
    }
  })
}
