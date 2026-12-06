import type { HiveMindIdentitySourceBackfillSummary } from "@vindcom/platform-core/enterprise-contracts/hivemind-console"
import { db } from "#db"
import { tenantTable } from "#schema"
import { auditLogHiveMindIdentitySourceBackfill } from "#lib/server/audit.ts"
import { isEnterpriseEditionRequired } from "#lib/server/enterprise/errors.ts"
import { loadHiveMindConsole } from "#lib/server/enterprise/loaders/hivemind-console.ts"
import { logger } from "#lib/server/server-logger.ts"

export const IDENTITY_SOURCE_BACKFILL_RETRY_DELAYS_MS: readonly number[] = [30_000, 120_000, 600_000]

type TenantBackfill = (tenantId: string) => Promise<HiveMindIdentitySourceBackfillSummary>

export type IdentitySourceBackfillRuntime = {
  readonly configured: () => boolean
  readonly tenantIds: () => Promise<readonly string[]>
  readonly backfill: () => Promise<TenantBackfill | null>
  readonly audit: (tenantId: string, summary: HiveMindIdentitySourceBackfillSummary) => Promise<void>
  readonly schedule: (run: () => void, delayMs: number) => void
}

async function installedBackfill(): Promise<TenantBackfill | null> {
  try {
    const hiveMind = await loadHiveMindConsole()
    return (tenantId) => hiveMind.maintenance.backfillIdentitySources(tenantId)
  } catch (error) {
    if (isEnterpriseEditionRequired(error)) return null
    throw error
  }
}

const defaultRuntime: IdentitySourceBackfillRuntime = {
  configured: () => (process.env.HIVEMIND_DATABASE_URL ?? "").trim() !== "",
  tenantIds: async () => (await db().select({ id: tenantTable.id }).from(tenantTable)).map((tenant) => tenant.id),
  backfill: installedBackfill,
  audit: (tenantId, summary) => auditLogHiveMindIdentitySourceBackfill({ tenantId, ...summary }),
  schedule: (run, delayMs) => {
    setTimeout(run, delayMs).unref()
  },
}

async function backfillTenant(
  runtime: IdentitySourceBackfillRuntime,
  backfill: TenantBackfill,
  tenantId: string,
  attempt: number,
): Promise<void> {
  try {
    const summary = await backfill(tenantId)
    if (summary.backfilled > 0) await runtime.audit(tenantId, summary)
    logger.info("HiveMind identity source backfill finished", { tenantId, ...summary })
  } catch (error) {
    const delayMs = IDENTITY_SOURCE_BACKFILL_RETRY_DELAYS_MS[attempt]
    if (delayMs === undefined) {
      logger.error("HiveMind identity source backfill gave up", { tenantId, attempts: attempt + 1, error })
      return
    }
    logger.warn("HiveMind identity source backfill failed; it will be retried", {
      tenantId,
      attempt: attempt + 1,
      retryInMs: delayMs,
      error,
    })
    runtime.schedule(() => {
      void backfillTenant(runtime, backfill, tenantId, attempt + 1)
    }, delayMs)
  }
}

export async function backfillHiveMindIdentitySources(
  runtime: IdentitySourceBackfillRuntime = defaultRuntime,
): Promise<void> {
  if (!runtime.configured()) return
  const backfill = await runtime.backfill()
  if (backfill === null) return
  for (const tenantId of await runtime.tenantIds()) await backfillTenant(runtime, backfill, tenantId, 0)
}
