import type { ObservabilityConsoleModule } from "@vindcom/platform-core/enterprise-contracts/observability-console"
import {
  isObservabilityConsoleAbsent,
  loadObservabilityConsole,
} from "#lib/server/enterprise/loaders/observability-console.ts"
import {
  createEnterpriseJobsLifecycle,
  ENTERPRISE_JOBS_INITIAL_RETRY_MS,
  ENTERPRISE_JOBS_MAX_RETRY_MS,
  nextEnterpriseJobsRetryDelay,
  type EnterpriseJobsOptions,
  type EnterpriseJobsStart,
} from "#lib/server/enterprise-jobs-lifecycle.ts"

export { CONSOLE_SHUTDOWN_EVENT, type ShutdownSignal } from "#lib/server/enterprise-jobs-lifecycle.ts"

export type ObservabilityJobsStart = EnterpriseJobsStart

export const OBSERVABILITY_JOBS_INITIAL_RETRY_MS = ENTERPRISE_JOBS_INITIAL_RETRY_MS
export const OBSERVABILITY_JOBS_MAX_RETRY_MS = ENTERPRISE_JOBS_MAX_RETRY_MS

type BackgroundJobsSource = Pick<ObservabilityConsoleModule, "backgroundJobs">

export type ObservabilityJobsOptions = EnterpriseJobsOptions<BackgroundJobsSource>

const lifecycle = createEnterpriseJobsLifecycle<BackgroundJobsSource>({
  label: "observability background jobs",
  load: loadObservabilityConsole,
  isAbsent: isObservabilityConsoleAbsent,
  jobs: (source) => source.backgroundJobs,
})

export function nextObservabilityRetryDelay(previousMs: number | null): number {
  return nextEnterpriseJobsRetryDelay(previousMs)
}

export function stopObservabilityBackgroundJobs(): void {
  lifecycle.stop()
}

export async function startObservabilityBackgroundJobs(
  options: ObservabilityJobsOptions = {},
): Promise<ObservabilityJobsStart> {
  return lifecycle.start(options)
}
