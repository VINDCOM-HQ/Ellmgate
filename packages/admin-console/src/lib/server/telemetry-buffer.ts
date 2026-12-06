export class TelemetryBuffer<T> {
  private rows: T[] = []
  private timer: ReturnType<typeof setTimeout> | undefined
  private writing: Promise<void> | undefined
  private stopped = false
  private failures = 0
  private dropped = 0
  private lastSuccessAt: string | null = null
  private lastFailureAt: string | null = null

  constructor(
    private readonly write: (rows: T[]) => Promise<unknown>,
    private readonly options = { capacity: 200, batchSize: 20, delayMs: 5_000 },
  ) {}

  health() {
    return {
      queued: this.rows.length,
      inFlight: Boolean(this.writing),
      failures: this.failures,
      dropped: this.dropped,
      lastSuccessAt: this.lastSuccessAt,
      lastFailureAt: this.lastFailureAt,
    }
  }

  enqueue(row: T): void {
    if (this.stopped) {
      this.dropped++
      return
    }
    if (this.rows.length >= this.options.capacity) {
      this.rows.shift()
      this.dropped++
    }
    this.rows.push(row)
    if (this.rows.length >= this.options.batchSize && !this.writing) void this.flush()
    else this.schedule()
  }

  private schedule(delayMs = this.options.delayMs): void {
    if (this.timer || this.stopped) return
    this.timer = setTimeout(() => {
      this.timer = undefined
      void this.flush()
    }, delayMs)
    this.timer.unref?.()
  }

  async flush(): Promise<void> {
    if (this.writing) return this.writing
    if (!this.rows.length) return
    if (this.timer) clearTimeout(this.timer)
    this.timer = undefined
    const failuresBefore = this.failures
    const batch = this.rows.splice(0, this.options.batchSize)
    this.writing = (async () => {
      try {
        await this.write(batch)
        this.lastSuccessAt = new Date().toISOString()
      } catch {
        this.failures++
        this.lastFailureAt = new Date().toISOString()
        const combined = [...batch, ...this.rows]
        this.dropped += Math.max(0, combined.length - this.options.capacity)
        this.rows = combined.slice(-this.options.capacity)
      }
    })()
    await this.writing
    this.writing = undefined
    if (this.rows.length)
      this.schedule(
        this.failures === failuresBefore && this.rows.length >= this.options.batchSize ? 0 : this.options.delayMs,
      )
  }

  async drain(timeoutMs = 5_000): Promise<boolean> {
    this.stop()
    const deadline = Date.now() + timeoutMs
    let timer: ReturnType<typeof setTimeout> | undefined
    const work = async () => {
      while ((this.rows.length || this.writing) && Date.now() < deadline) {
        const failuresBefore = this.failures
        await this.flush()
        if (this.failures > failuresBefore) return false
      }
      return this.rows.length === 0 && !this.writing
    }
    try {
      return await Promise.race([
        work(),
        new Promise<boolean>((resolve) => {
          timer = setTimeout(() => resolve(false), timeoutMs)
        }),
      ])
    } finally {
      if (timer) clearTimeout(timer)
    }
  }

  stop(): void {
    this.stopped = true
    if (this.timer) clearTimeout(this.timer)
    this.timer = undefined
  }
}
