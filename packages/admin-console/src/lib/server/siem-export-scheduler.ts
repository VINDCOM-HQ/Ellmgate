import type { SiemExportSchedulerHost } from "@vindcom/platform-core/enterprise-contracts/siem-export-scheduler"
import { deliverSiemBatch } from "./siem-export-queue"
import { openSiemSigningSecret } from "./siem-signing-secret"
import { configuredDeploymentTenant, findDeploymentTenant } from "./gateway-tenant"
import { logger } from "./server-logger"
import { isTableMissing } from "#lib/server/api-utils.ts"
import { getEffectiveLicenseContext, hasLicenseFeature } from "#lib/server/license-features.ts"
import { isEnterpriseEditionRequired } from "#lib/server/enterprise/errors.ts"
import { loadSiemExportScheduler } from "#lib/server/enterprise/loaders/siem-export-scheduler.ts"

interface SchedulerState {
  intervalId: ReturnType<typeof setInterval> | null
  isRunning: boolean
}

const state: SchedulerState = {
  intervalId: null,
  isRunning: false,
}

const TICK_MS = 60_000

export const siemExportSchedulerHost: SiemExportSchedulerHost = {
  deploymentTenantId: async () => (await configuredDeploymentTenant()).id,
  licensed: async (tenantId) => {
    const license = await getEffectiveLicenseContext(tenantId)
    return hasLicenseFeature(license, "siemExport") && hasLicenseFeature(license, "auditExport")
  },
  deliverBatch: async (request) =>
    deliverSiemBatch({ ...request, signingSecret: await openSiemSigningSecret(request.tenantId) }),
  reportFailure: (tenantId, error) => logger.error("siem export failed", { tenantId, error }),
}

export async function processSiemExports(): Promise<void> {
  try {
    if (!(await findDeploymentTenant())) return
    const scheduler = await loadSiemExportScheduler()
    await scheduler.runOnce(siemExportSchedulerHost)
  } catch (error) {
    if (isEnterpriseEditionRequired(error)) {
      stopSiemExportScheduler()
      return
    }
    if (isTableMissing(error)) return
    throw error
  }
}

function tick(label: string): void {
  processSiemExports().catch((error) => {
    logger.error(label, { error })
  })
}

export function startSiemExportScheduler(): void {
  if (process.env.SIEM_EXPORT_SCHEDULER_ENABLED === "false") return
  if (state.isRunning) return
  state.isRunning = true
  tick("siem export scheduler initial run failed")
  state.intervalId = setInterval(() => tick("siem export scheduler run failed"), TICK_MS)
}

export function stopSiemExportScheduler(): void {
  if (state.intervalId) {
    clearInterval(state.intervalId)
    state.intervalId = null
  }
  state.isRunning = false
}
