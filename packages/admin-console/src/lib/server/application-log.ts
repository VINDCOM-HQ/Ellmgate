import { db } from "#db"
import { applicationLogTable } from "#schema"
import type { ObservabilityLogEntry } from "@vindcom/platform-core/schemas/observability-log"
import { mapLogEntryToRow } from "./application-log-map"
import { loadEnterpriseScanners } from "./enterprise-loader"
import { withTelemetrySystemDb } from "./telemetry-system-db"

async function preloadScanners(): Promise<void> {
  try {
    await loadEnterpriseScanners()
  } catch {
    return
  }
}

export async function insertApplicationLogs(entries: ObservabilityLogEntry[]): Promise<number> {
  if (entries.length === 0) return 0
  await preloadScanners()
  const rows = entries.map(mapLogEntryToRow)
  if (rows.some((row) => row.tenantId === null)) {
    await withTelemetrySystemDb(async () => {
      await db().insert(applicationLogTable).values(rows)
    })
  } else {
    await db().insert(applicationLogTable).values(rows)
  }
  return rows.length
}
