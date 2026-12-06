import { describe, expect, it } from "bun:test"
import { readSseStream, type SseMessage } from "@ellmgate-ai/util/sse"
import { rotationJobStream } from "./job"
import { rotationJob, type RotationView } from "./progress"

const VIEW: RotationView = {
  id: "01a21f73-9c00-7000-8000-000000000001",
  status: "running",
  phase: "resealing",
  fromVersion: 1,
  toVersion: 2,
  resealed: 0,
  remaining: 3,
  unreadable: 0,
  blockedReason: null,
  families: [],
  startedAt: "2026-11-28T00:00:00.000Z",
  updatedAt: "2026-11-28T00:00:00.000Z",
  completedAt: null,
  cancelledAt: null,
}

async function collect(stream: ReadableStream<Uint8Array>): Promise<SseMessage[]> {
  const events: SseMessage[] = []
  await readSseStream(stream, (message) => {
    events.push(message)
  })
  return events
}

describe("rotation job event stream", () => {
  it("keeps polling a running job and ends with one job.succeeded once it completes", async () => {
    const states = [
      VIEW,
      VIEW,
      { ...VIEW, status: "completed" as const, phase: "completed" as const, completedAt: VIEW.startedAt },
    ]
    const loads = { count: 0 }
    const load = async () => rotationJob(states[Math.min(loads.count++, states.length - 1)]!)
    const events = await collect(rotationJobStream(load, new AbortController().signal, { pollMs: 5 }))
    expect(events.map((event) => event.event)).toEqual(["job.succeeded"])
    expect(JSON.parse(events[0]!.data)).toMatchObject({ status: "succeeded", result: { toVersion: 2 } })
    expect(loads.count).toBe(3)
  })

  it("ends without a terminal event when the client goes away", async () => {
    const controller = new AbortController()
    const stream = rotationJobStream(async () => rotationJob(VIEW), controller.signal, { pollMs: 5 })
    setTimeout(() => controller.abort(), 30)
    expect(await collect(stream)).toEqual([])
  })

  it("closes a stream that has run for its maximum lifetime so the client reconnects", async () => {
    const stream = rotationJobStream(async () => rotationJob(VIEW), new AbortController().signal, {
      pollMs: 5,
      maxMs: 30,
    })
    expect(await collect(stream)).toEqual([])
  })
})

describe("a cancelled rotation job", () => {
  const cancelled: RotationView = {
    ...VIEW,
    status: "cancelled",
    phase: "cancelled",
    blockedReason: "tenant_secret_unreadable",
    cancelledAt: "2026-11-28T00:05:00.000Z",
  }

  it("is a failed job with a fixed cancellation error and no result", () => {
    expect(rotationJob(cancelled)).toMatchObject({
      status: "failed",
      finishedAt: "2026-11-28T00:05:00.000Z",
      result: null,
      error: { code: "rotation_cancelled" },
    })
    expect(rotationJob(cancelled).error?.message).toContain("previous key stays active")
  })

  it("ends its event stream with one job.failed", async () => {
    const events = await collect(rotationJobStream(async () => rotationJob(cancelled), new AbortController().signal))
    expect(events.map((event) => event.event)).toEqual(["job.failed"])
  })
})
