import type { ShadowAiExportScope, ShadowAiFindingRow } from "@vindcom/platform-core/enterprise-contracts/shadow-ai"
import { csvCell } from "#lib/server/csv-cell.ts"

const COLUMNS: ReadonlyArray<readonly [string, (row: ShadowAiFindingRow) => string]> = [
  ["device", (row) => row.hostname],
  ["platform", (row) => row.platform],
  ["user_email", (row) => row.userEmail],
  ["user_name", (row) => row.userName],
  ["component_id", (row) => row.componentId],
  ["catalogue_id", (row) => row.catalogueId],
  ["name", (row) => row.name],
  ["vendor", (row) => row.vendor],
  ["source", (row) => row.source],
  ["version", (row) => row.version],
  ["verdict", (row) => row.verdict],
  ["enforcement", (row) => row.enforcement],
  ["enforcement_gaps", (row) => row.gaps.join(" ")],
  ["remediation_routes", (row) => row.routes.join(" ")],
  ["status", (row) => row.status],
  ["status_reason", (row) => row.statusReason],
  ["status_expires_at", (row) => row.statusExpiresAt],
  ["needs_action", (row) => (row.needsAction ? "yes" : "no")],
  ["first_seen_at", (row) => row.firstSeenAt],
  ["last_seen_at", (row) => row.lastSeenAt],
  ["last_scanned_at", (row) => row.lastScannedAt],
]

export function shadowAiFindingsCsv(rows: readonly ShadowAiFindingRow[]): string {
  const header = COLUMNS.map(([name]) => name).join(",")
  const lines = rows.map((row) => COLUMNS.map(([, pick]) => csvCell(pick(row))).join(","))
  return [header, ...lines].join("\r\n") + "\r\n"
}

export function shadowAiExportFilename(scope: ShadowAiExportScope, at: Date): string {
  const day = at.toISOString().slice(0, 10)
  return scope === "needs_action" ? `shadow-ai-needs-action-${day}.csv` : `shadow-ai-findings-${day}.csv`
}

export function shadowAiCsvDownload(body: string, filename: string): Response {
  return new Response(body, {
    status: 200,
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${filename}"`,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  })
}
