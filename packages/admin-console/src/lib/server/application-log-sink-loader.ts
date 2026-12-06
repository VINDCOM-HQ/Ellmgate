import type { StructuredLogEntry } from "@ellmgate-ai/util/structured-logger"

export interface SinkModule {
  enqueueApplicationLog(entry: StructuredLogEntry): void
  drainApplicationLogs(): Promise<unknown>
}

export interface SinkLoaderOptions {
  readonly load: () => Promise<Partial<SinkModule>>
  readonly now: () => number
  readonly report: (error: unknown) => void
}

const INITIAL_BACKOFF_MS = 1_000
const MAX_BACKOFF_MS = 60_000

function isSinkModule(value: Partial<SinkModule>): value is SinkModule {
  return typeof value.enqueueApplicationLog === "function" && typeof value.drainApplicationLogs === "function"
}

export class SinkUnavailableError extends Error {
  constructor() {
    super("application log sink unavailable; retry scheduled")
    this.name = "SinkUnavailableError"
  }
}

export class ApplicationLogSinkLoader {
  private loading: Promise<SinkModule> | undefined
  private failures = 0
  private dropped = 0
  private reported = false
  private backoffMs = INITIAL_BACKOFF_MS
  private retryAt = 0

  constructor(private readonly options: SinkLoaderOptions) {}

  load(): Promise<SinkModule> {
    if (this.loading) return this.loading
    if (this.options.now() < this.retryAt) {
      this.dropped += 1
      return Promise.reject(new SinkUnavailableError())
    }
    this.loading = this.options
      .load()
      .then((module) => {
        if (!isSinkModule(module)) throw new Error("application log sink module is incomplete")
        return module
      })
      .then(
        (module) => {
          this.reported = false
          this.backoffMs = INITIAL_BACKOFF_MS
          this.retryAt = 0
          return module
        },
        (error: unknown) => {
          this.loading = undefined
          this.recordFailure(error)
          throw error
        },
      )
    return this.loading
  }

  failureCount(): number {
    return this.failures
  }

  droppedCount(): number {
    return this.dropped
  }

  private recordFailure(error: unknown): void {
    this.failures += 1
    this.retryAt = this.options.now() + this.backoffMs
    this.backoffMs = Math.min(this.backoffMs * 2, MAX_BACKOFF_MS)
    if (this.reported) return
    this.reported = true
    this.options.report(error)
  }
}
