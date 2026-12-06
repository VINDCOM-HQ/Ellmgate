import { catchUpMetricRollups, pruneMetricSamples } from "./metric-rollup"
import { logger } from "./server-logger"

interface SchedulerState {
  intervalId: ReturnType<typeof setInterval> | null
  isRunning: boolean
}

const state: SchedulerState = {
  intervalId: null,
  isRunning: false,
}

const health = { lastSuccessAt: null as string | null, lastFailureAt: null as string | null }
let running = false
export function metricRollupHealth() {
  return { ...health, running }
}

async function runRollup(): Promise<void> {
  if (running) return
  running = true
  try {
    const rolled = await catchUpMetricRollups()
    const pruned = await pruneMetricSamples()
    health.lastSuccessAt = new Date().toISOString()
    logger.info("metric rollup completed", { rolled, pruned })
  } catch (error) {
    health.lastFailureAt = new Date().toISOString()
    throw error
  } finally {
    running = false
  }
}

export function startMetricRollupScheduler(): void {
  if (process.env.METRIC_ROLLUP_SCHEDULER_ENABLED === "false") return
  if (state.isRunning) return
  state.isRunning = true

  runRollup().catch((error) => {
    logger.error("metric rollup initial run failed", {
      error: error,
    })
  })

  state.intervalId = setInterval(() => {
    runRollup().catch((error) => {
      logger.error("metric rollup scheduled run failed", {
        error: error,
      })
    })
  }, 60 * 60_000)
}

export function stopMetricRollupScheduler(): void {
  if (state.intervalId) {
    clearInterval(state.intervalId)
    state.intervalId = null
  }
  state.isRunning = false
}
