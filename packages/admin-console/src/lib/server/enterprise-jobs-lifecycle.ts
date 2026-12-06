import { logger } from "#lib/server/server-logger.ts"

export type EnterpriseJobsStart = "started" | "edition_absent" | "retrying" | "stopped"

export const ENTERPRISE_JOBS_INITIAL_RETRY_MS = 30_000
export const ENTERPRISE_JOBS_MAX_RETRY_MS = 300_000
export const CONSOLE_SHUTDOWN_EVENT = "sveltekit:shutdown"

export type EnterpriseBackgroundJobs = {
  readonly start: () => void
  readonly stop: () => void
}

type RetryTimer = ReturnType<typeof setTimeout>

export type ShutdownSignal = {
  readonly once: (event: string, listener: () => void) => unknown
}

export type EnterpriseJobsOptions<T> = {
  readonly load?: () => Promise<T>
  readonly schedule?: (run: () => void, delayMs: number) => RetryTimer
  readonly cancel?: (timer: RetryTimer) => void
  readonly shutdown?: ShutdownSignal
}

export type EnterpriseJobsConfig<T> = {
  readonly label: string
  readonly load: () => Promise<T>
  readonly isAbsent: (error: unknown) => boolean
  readonly jobs: (source: T) => EnterpriseBackgroundJobs
}

export type EnterpriseJobsLifecycle<T> = {
  readonly start: (options?: EnterpriseJobsOptions<T>) => Promise<EnterpriseJobsStart>
  readonly stop: () => void
}

type LifecycleState = {
  readonly generation: number
  readonly started: EnterpriseBackgroundJobs | null
  readonly retry: RetryTimer | null
  readonly cancel: (timer: RetryTimer) => void
}

type Attempt<T> = {
  readonly generation: number
  readonly load: () => Promise<T>
  readonly schedule: (run: () => void, delayMs: number) => RetryTimer
  readonly delayMs: number | null
}

const IDLE: LifecycleState = { generation: 0, started: null, retry: null, cancel: clearTimeout }

export function nextEnterpriseJobsRetryDelay(previousMs: number | null): number {
  if (previousMs === null) return ENTERPRISE_JOBS_INITIAL_RETRY_MS
  return Math.min(previousMs * 2, ENTERPRISE_JOBS_MAX_RETRY_MS)
}

export function createEnterpriseJobsLifecycle<T>(config: EnterpriseJobsConfig<T>): EnterpriseJobsLifecycle<T> {
  let state: LifecycleState = IDLE
  let armedSignals: ReadonlySet<ShutdownSignal> = new Set()

  const isCurrent = (attempt: Attempt<T>): boolean => attempt.generation === state.generation

  const scheduleRetry = (attempt: Attempt<T>, error: unknown): EnterpriseJobsStart => {
    const delayMs = nextEnterpriseJobsRetryDelay(attempt.delayMs)
    logger.error(`${config.label} failed to start; retrying`, { error, retryInMs: delayMs })
    const retry = attempt.schedule(() => {
      void attemptStart({ ...attempt, delayMs })
    }, delayMs)
    state = { ...state, retry }
    return "retrying"
  }

  const attemptStart = async (attempt: Attempt<T>): Promise<EnterpriseJobsStart> => {
    try {
      const source = await attempt.load()
      if (!isCurrent(attempt)) return "stopped"
      const jobs = config.jobs(source)
      startOrUnwind(jobs)
      state = { ...state, started: jobs, retry: null }
      return "started"
    } catch (error) {
      if (!isCurrent(attempt)) return "stopped"
      if (!config.isAbsent(error)) return scheduleRetry(attempt, error)
      logger.info(`${config.label} not started: Enterprise edition not installed`)
      state = { ...state, retry: null }
      return "edition_absent"
    }
  }

  const stopQuietly = (jobs: EnterpriseBackgroundJobs): void => {
    try {
      jobs.stop()
    } catch (error) {
      logger.warn(`${config.label} could not be stopped after a failed start`, { error })
    }
  }

  const startOrUnwind = (jobs: EnterpriseBackgroundJobs): void => {
    try {
      jobs.start()
    } catch (error) {
      stopQuietly(jobs)
      throw error
    }
  }

  const stop = (): void => {
    const current = state
    try {
      if (current.retry) current.cancel(current.retry)
      current.started?.stop()
    } finally {
      state = { ...IDLE, generation: current.generation + 1 }
    }
  }

  const armShutdown = (signal: ShutdownSignal): void => {
    if (armedSignals.has(signal)) return
    armedSignals = new Set([...armedSignals, signal])
    signal.once(CONSOLE_SHUTDOWN_EVENT, () => {
      armedSignals = new Set([...armedSignals].filter((armed) => armed !== signal))
      stop()
    })
  }

  const stopBeforeRestart = (): void => {
    try {
      stop()
    } catch (error) {
      logger.warn(`${config.label} could not be stopped before a restart`, { error })
    }
  }

  const start = async (options: EnterpriseJobsOptions<T> = {}): Promise<EnterpriseJobsStart> => {
    stopBeforeRestart()
    state = { ...state, cancel: options.cancel ?? clearTimeout }
    armShutdown(options.shutdown ?? process)
    return attemptStart({
      generation: state.generation,
      load: options.load ?? config.load,
      schedule: options.schedule ?? ((run, delayMs) => setTimeout(run, delayMs)),
      delayMs: null,
    })
  }

  return { start, stop }
}
