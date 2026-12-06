import { describe, expect, test } from "bun:test"
import { TelemetryBuffer } from "./telemetry-buffer"

describe("telemetry delivery buffer", () => {
  test("drains pending batches and stops accepting new work", async () => {
    const received: number[] = []
    const queue = new TelemetryBuffer<number>(
      async (rows) => {
        received.push(...rows)
      },
      { capacity: 10, batchSize: 2, delayMs: 60_000 },
    )
    for (let i = 1; i <= 5; i++) queue.enqueue(i)
    expect(await queue.drain()).toBe(true)
    expect(received).toEqual([1, 2, 3, 4, 5])
    queue.enqueue(6)
    expect(queue.health()).toMatchObject({ queued: 0, dropped: 1, inFlight: false })
  })
  test("drain has a bounded deadline for an unavailable sink", async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const queue = new TelemetryBuffer<number>(async () => gate, { capacity: 10, batchSize: 2, delayMs: 60_000 })
    queue.enqueue(1)
    expect(await queue.drain(10)).toBe(false)
    release()
    await queue.flush()
  })
  test("retains a failed batch for retry and reports failure", async () => {
    let attempts = 0
    const received: number[] = []
    const queue = new TelemetryBuffer<number>(
      async (rows) => {
        if (++attempts === 1) throw new Error("offline")
        received.push(...rows)
      },
      { capacity: 3, batchSize: 2, delayMs: 60_000 },
    )
    queue.enqueue(1)
    await queue.flush()
    expect(queue.health()).toMatchObject({ queued: 1, failures: 1, dropped: 0 })
    await queue.flush()
    expect(received).toEqual([1])
    queue.stop()
  })
  test("bounds pending work and reports drops while one writer is blocked", async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    let active = 0
    let maxActive = 0
    const queue = new TelemetryBuffer<number>(
      async () => {
        active++
        maxActive = Math.max(active, maxActive)
        await gate
        active--
      },
      { capacity: 3, batchSize: 1, delayMs: 60_000 },
    )
    queue.enqueue(1)
    const writing = queue.flush()
    for (let i = 2; i < 10; i++) queue.enqueue(i)
    expect(queue.health().queued).toBeLessThanOrEqual(3)
    expect(queue.health().dropped).toBeGreaterThan(0)
    release()
    await writing
    await queue.flush()
    expect(maxActive).toBe(1)
    queue.stop()
  })
})
