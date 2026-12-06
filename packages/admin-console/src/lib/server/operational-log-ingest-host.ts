import { eq } from "drizzle-orm"
import { db } from "#db"
import { securityConfigTable } from "#schema"
import type {
  OperationalLogIngestHost,
  OperationalLogScope,
} from "@vindcom/platform-core/enterprise-contracts/operational-telemetry"
import type { ObservabilityIngestBatch } from "@vindcom/platform-core/schemas/observability-log"
import { insertApplicationLogs } from "./application-log"
import { normalizeAgentLogEntries } from "./application-log-ingest"
import { findAgentCallerUser } from "./agent-caller"

async function operationalLogExportAllowed(tenantId: string): Promise<boolean> {
  const [security] = await db()
    .select({ allowOperationalLogExport: securityConfigTable.allowOperationalLogExport })
    .from(securityConfigTable)
    .where(eq(securityConfigTable.tenantId, tenantId))
    .limit(1)
  return security?.allowOperationalLogExport === true
}

async function storeLogs(batch: ObservabilityIngestBatch, scope: OperationalLogScope): Promise<number> {
  return insertApplicationLogs(normalizeAgentLogEntries(batch.entries, scope))
}

export const operationalLogIngestHost: OperationalLogIngestHost = {
  operationalLogExportAllowed,
  findCaller: findAgentCallerUser,
  storeLogs,
}
