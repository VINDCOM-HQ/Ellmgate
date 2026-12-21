import { assertConsoleDatabaseRoles } from "@vindcom/admin-console-core"
import { ProcessSingleton } from "@vindcom/admin-console-core/process-singleton"
import { startLicenseHeartbeat } from "#lib/license-heartbeat.ts"
import { startVersionChecker } from "#lib/version-checker.ts"
import { deleteStaleAgentRegistrations } from "#lib/server/agent-registration.ts"
import { runAutoMigrations } from "#lib/server/auto-migrate.ts"
import { restoreFromEnvironment } from "#lib/server/disaster-recovery/restore.ts"
import { IDENTITY_PROVIDER_CHANGED_CHANNEL } from "#lib/server/config-publisher.ts"
import { startConsoleInstanceHeartbeat } from "#lib/server/console-instance.ts"
import { auditOverdueDataKeys } from "#lib/server/data-key-monitor.ts"
import { startDataKeyRotationScheduler } from "#lib/server/data-key-rotation/scheduler.ts"
import { BuiltInPersonas } from "#lib/server/built-in-personas.ts"
import { prepareFirstRunSetupCode } from "#lib/server/first-run-setup.ts"
import { requireGatewayUrl } from "#lib/server/gateway-url-config.ts"
import { findDeploymentTenant } from "#lib/server/gateway-tenant.ts"
import { purgeExpiredIntegrationKeyArtifacts } from "#lib/server/integration-access-key.ts"
import { envForIdentityProvider } from "#runtime-env"
import { assertConsoleExtensionsEnv, loadOptionalConsoleExtensions } from "#lib/server/enterprise-loader.ts"
import { startEnrollmentRetentionScheduler } from "#lib/server/enrollment/retention.ts"
import { startEvaluationSchedulers } from "#lib/server/evaluations-lifecycle.ts"
import { startGatewayRequestLogPurgeScheduler } from "#lib/server/gateway-request-log-purge.ts"
import { auditPolicyPriorityRenumbering } from "#lib/server/policy-priority-renumbering-audit.ts"
import { IdentityProviderStore } from "#lib/server/identity-provider-store.ts"
import {
  loadIdentityProviderAtStartup,
  startIdentityProviderLicenceRefresh,
} from "#lib/server/identity-provider-licence-sync.ts"
import { rewrapBuiltinDeks } from "#lib/server/kek-rotation.ts"
import { syncAllStoredLicensesOnStartup } from "#lib/server/license-sync.ts"
import { startMcpDiscoveryScheduler } from "#lib/server/mcp-discovery-scheduler.ts"
import { startMetricRollupScheduler } from "#lib/server/metric-rollup-scheduler.ts"
import { startObservabilityBackgroundJobs } from "#lib/server/observability-lifecycle.ts"
import { startModelsDevCatalogRefresh } from "#lib/server/models-dev.ts"
import { startObservabilityRetentionScheduler } from "#lib/server/observability-retention.ts"
import { cleanupLimiters } from "#lib/server/rate-limiters.ts"
import { PasswordScreen } from "#lib/server/password-screen.ts"
import { getSubscriberClient, initRedis } from "#lib/server/redis.ts"
import { drainTelemetryLogs, logger } from "#lib/server/server-logger.ts"
import { startSessionExportPurgeScheduler } from "#lib/server/session-export/purge.ts"
import { startSiemExportScheduler } from "#lib/server/siem-export-scheduler.ts"
import { runFatalTask, runIsolatedTasks, type StartupTask } from "#lib/server/startup-task-runner.ts"
import { startWebThreatFeedScheduler } from "#lib/server/web-threat-feeds/scheduler.ts"

const STALE_AGENT_CLEANUP_INTERVAL_MS = 3_600_000
const BACKGROUND_JOBS_KEY = "admin-console:background-jobs"
const INTEGRATION_KEY_ARTIFACT_CLEANUP_INTERVAL_MS = 5 * 60 * 1000

export async function runBootMigrations(): Promise<void> {
  await runFatalTask(
    "gateway URL check",
    async () => requireGatewayUrl(envForIdentityProvider()),
    (message, context) => logger.error(message, context),
  )
  await runFatalTask(
    "Enterprise configuration check",
    () => assertConsoleExtensionsEnv(),
    (message, context) => logger.error(message, context),
  )
  await runFatalTask(
    "auto-migration",
    async () => {
      await runAutoMigrations()
      await assertConsoleDatabaseRoles()
      await restoreFromEnvironment()
    },
    (message, context) => logger.error(message, context),
  )
  await runFatalTask("first-run setup code", prepareFirstRunSetupCode, (message, context) =>
    logger.error(message, context),
  )
  process.once("sveltekit:shutdown", () => {
    void drainTelemetryLogs()
  })
}

async function subscribeToIdentityProviderChanges(): Promise<void> {
  const subscriber = await getSubscriberClient()
  if (!subscriber) return
  await subscriber.subscribe(IDENTITY_PROVIDER_CHANGED_CHANNEL)
  subscriber.on("message", (channel: string) => {
    if (channel !== IDENTITY_PROVIDER_CHANGED_CHANNEL) return
    void IdentityProviderStore.refresh().catch((error) => logger.error("identity provider refresh failed", { error }))
  })
}

async function runConsoleExtensionStartupTasks(): Promise<void> {
  const extensions = await loadOptionalConsoleExtensions()
  if (extensions === null) return
  await runIsolatedTasks(extensions.startupTasks, (message, context) => logger.error(message, context))
}

const STARTUP_TASKS: readonly StartupTask[] = [
  { name: "KEK re-wrap", run: rewrapBuiltinDeks },
  { name: "data key crypto-period check", run: auditOverdueDataKeys },
  { name: "built-in personas", run: BuiltInPersonas.ensureForAllTenants },
  { name: "identity provider config load", run: loadIdentityProviderAtStartup },
  { name: "redis init (will retry on demand)", run: initRedis },
  { name: "identity provider subscription", run: subscribeToIdentityProviderChanges },
  { name: "Enterprise extension startup tasks", run: runConsoleExtensionStartupTasks },
  { name: "policy priority renumbering audit", run: () => auditPolicyPriorityRenumbering() },
]

export async function runStartupTasks(): Promise<void> {
  await runIsolatedTasks(STARTUP_TASKS, (message, context) => logger.error(message, context))
}

async function cleanupStaleAgents(): Promise<void> {
  try {
    const count = await deleteStaleAgentRegistrations()
    if (count > 0) logger.info("removed stale agent registrations", { count })
  } catch (error) {
    logger.error("stale agent cleanup failed", { error })
  }
}

async function cleanupIntegrationKeyArtifacts(): Promise<void> {
  try {
    const tenant = await findDeploymentTenant()
    if (tenant) await purgeExpiredIntegrationKeyArtifacts(tenant.id)
  } catch (error) {
    logger.error("expired integration key artifact cleanup failed", { error })
  }
}

export function startBackgroundJobs(): void {
  if (!ProcessSingleton.claimOnce(BACKGROUND_JOBS_KEY)) {
    logger.info("background jobs already run in this process; restart the console to load scheduler changes")
    return
  }
  PasswordScreen.preload()
  setInterval(() => {
    cleanupLimiters()
    void cleanupStaleAgents()
  }, STALE_AGENT_CLEANUP_INTERVAL_MS)
  void cleanupStaleAgents()
  void cleanupIntegrationKeyArtifacts()
  setInterval(() => void cleanupIntegrationKeyArtifacts(), INTEGRATION_KEY_ARTIFACT_CLEANUP_INTERVAL_MS).unref()
  startLicenseHeartbeat()
  startIdentityProviderLicenceRefresh()
  syncAllStoredLicensesOnStartup().catch((error) => logger.error("startup license sync failed", { error }))
  startVersionChecker()
  void startEvaluationSchedulers()
  void startObservabilityBackgroundJobs()
  startMetricRollupScheduler()
  startSiemExportScheduler()
  startMcpDiscoveryScheduler()
  startWebThreatFeedScheduler()
  startGatewayRequestLogPurgeScheduler()
  startObservabilityRetentionScheduler()
  startSessionExportPurgeScheduler()
  startEnrollmentRetentionScheduler()
  startConsoleInstanceHeartbeat()
  startDataKeyRotationScheduler()
  startModelsDevCatalogRefresh()
}
