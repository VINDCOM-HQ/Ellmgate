import { describe, expect, it } from "bun:test"
import { ApplicationLogSinkLoader, type SinkModule } from "./application-log-sink-loader"

const SINK: SinkModule = { enqueueApplicationLog: () => {}, drainApplicationLogs: async () => true }

function harness(results: (() => Promise<Partial<SinkModule>>)[]) {
  let clock = 1_000
  let calls = 0
  const reports: unknown[] = []
  const loader = new ApplicationLogSinkLoader({
    load: async () => {
      const next = results[Math.min(calls, results.length - 1)]
      calls += 1
      return next ? next() : SINK
    },
    now: () => clock,
    report: (error) => reports.push(error),
  })
  return {
    loader,
    advance: (ms: number) => {
      clock += ms
    },
    calls: () => calls,
    reports,
  }
}

const failing = async (): Promise<Partial<SinkModule>> => {
  throw new Error("import failed")
}

describe("ApplicationLogSinkLoader", () => {
  it("does not re-import on every line while the sink is down, and retries after a doubling backoff", async () => {
    const h = harness([failing, failing, async () => SINK])
    await expect(h.loader.load()).rejects.toThrow("import failed")
    await expect(h.loader.load()).rejects.toThrow("unavailable")
    await expect(h.loader.load()).rejects.toThrow("unavailable")
    expect(h.calls()).toBe(1)
    h.advance(1_000)
    await expect(h.loader.load()).rejects.toThrow("import failed")
    expect(h.calls()).toBe(2)
    h.advance(1_000)
    await expect(h.loader.load()).rejects.toThrow("unavailable")
    h.advance(1_000)
    await expect(h.loader.load()).resolves.toBe(SINK)
    expect(h.calls()).toBe(3)
    expect(h.loader.failureCount()).toBe(2)
    expect(h.loader.droppedCount()).toBe(3)
    expect(h.reports).toHaveLength(1)
  })

  it("treats an incomplete module as a failure and caps the backoff", async () => {
    const h = harness([async () => ({})])
    for (let attempt = 0; attempt < 10; attempt += 1) {
      await h.loader.load().catch(() => undefined)
      h.advance(60_000)
    }
    expect(h.calls()).toBe(10)
    expect(h.reports).toHaveLength(1)
  })

  it("reports again after a recovery and a new failure streak", async () => {
    const h = harness([failing, async () => SINK])
    await h.loader.load().catch(() => undefined)
    h.advance(1_000)
    await h.loader.load()
    expect(h.reports).toHaveLength(1)
  })
})
