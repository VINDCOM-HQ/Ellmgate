import type { ConsoleChangeHistory } from "@vindcom/platform-core/enterprise-contracts/console-change-history"
import type { SiemAuditSource, SiemConsoleChangeV1 } from "@vindcom/platform-core/schemas/siem-record"
import { logger } from "./server-logger"

export type SiemChangeValues = ReadonlyMap<string, SiemConsoleChangeV1>

export const NO_CHANGE_VALUES: SiemChangeValues = new Map()

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function signedDigest(row: SiemAuditSource): string | null {
  const change = row.details?.change
  if (!isRecord(change)) return null
  return typeof change.valuesDigest === "string" ? change.valuesDigest : null
}

async function historyModule(tenantId: string): Promise<ConsoleChangeHistory.Module | null> {
  const licence = await import("#lib/server/license-features.ts")
  if (!licence.hasLicenseFeature(await licence.getEffectiveLicenseContext(tenantId), "auditTrail")) return null
  const loader = await import("#lib/server/enterprise/loaders/console-change-history.ts")
  return loader.loadOptionalConsoleChangeHistory()
}

function bound(
  rows: readonly SiemAuditSource[],
  stored: ReadonlyMap<string, ConsoleChangeHistory.StoredValues>,
): SiemChangeValues {
  return new Map(
    rows.flatMap((row) => {
      const values = stored.get(row.id)
      if (!values || values.valuesDigest !== signedDigest(row)) return []
      const change: SiemConsoleChangeV1 = {
        before: values.before,
        after: values.after,
        complete: values.complete,
        valuesDigest: values.valuesDigest,
      }
      return [[row.id, change] as const]
    }),
  )
}

export async function siemChangeValues(tenantId: string, rows: readonly SiemAuditSource[]): Promise<SiemChangeValues> {
  const changes = rows.filter((row) => signedDigest(row) !== null)
  if (changes.length === 0) return NO_CHANGE_VALUES
  try {
    const history = await historyModule(tenantId)
    if (!history) return NO_CHANGE_VALUES
    return bound(changes, await history.valuesFor(tenantId, changes.map((row) => row.id)))
  } catch (error) {
    logger.warn("siem console change values unavailable", {
      security: true,
      event: "siem_console_change_values_unavailable",
      tenantId,
      errorName: error instanceof Error ? error.name : typeof error,
    })
    return NO_CHANGE_VALUES
  }
}
