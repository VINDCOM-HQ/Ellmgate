import { isEnterpriseEditionRequired } from "#lib/server/enterprise/errors.ts"
import { logger } from "#lib/server/server-logger.ts"
import { loadThreatFeeds } from "./runtime"

export const WEB_THREAT_FEED_SWEEP_INTERVAL_MS = 5 * 60 * 1000

interface SchedulerState {
  intervalId: ReturnType<typeof setInterval> | null
  isRunning: boolean
  sweepInFlight: boolean
}

const state: SchedulerState = { intervalId: null, isRunning: false, sweepInFlight: false }

export async function runThreatFeedSweep(): Promise<void> {
  if (state.sweepInFlight) return
  state.sweepInFlight = true
  try {
    const feeds = await loadThreatFeeds()
    await feeds.sweep()
  } catch (error) {
    if (isEnterpriseEditionRequired(error)) {
      stopWebThreatFeedScheduler()
      return
    }
    throw error
  } finally {
    state.sweepInFlight = false
  }
}

function logSweepFailure(message: string) {
  return (error: unknown) => {
    logger.error(message, { error: error })
  }
}

export function startWebThreatFeedScheduler(intervalMs: number = WEB_THREAT_FEED_SWEEP_INTERVAL_MS): void {
  if (process.env.WEB_THREAT_FEED_SCHEDULER_ENABLED === "false") return
  if (state.isRunning) return
  state.isRunning = true
  runThreatFeedSweep().catch(logSweepFailure("threat feed scheduler initial run failed"))
  state.intervalId = setInterval(() => {
    runThreatFeedSweep().catch(logSweepFailure("threat feed scheduler run failed"))
  }, intervalMs)
}

export function stopWebThreatFeedScheduler(): void {
  if (state.intervalId) {
    clearInterval(state.intervalId)
    state.intervalId = null
  }
  state.isRunning = false
  state.sweepInFlight = false
}
