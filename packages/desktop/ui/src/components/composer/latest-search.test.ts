import { describe, expect, test } from "bun:test"
import { createLatestSearch, MENTION_SEARCH_DELAY_MS, pauseFor, type Pause } from "./latest-search"

type Deferred<T> = { promise: Promise<T>; resolve: (value: T) => void; reject: (error: Error) => void }

function deferred<T>(): Deferred<T> {
  const handlers: { resolve?: (value: T) => void; reject?: (error: Error) => void } = {}
  const promise = new Promise<T>((resolve, reject) => {
    handlers.resolve = resolve
    handlers.reject = reject
  })
  return {
    promise,
    resolve: (value) => handlers.resolve?.(value),
    reject: (error) => handlers.reject?.(error),
  }
}

function manualPause() {
  const waits: Array<{ ms: number; signal: AbortSignal; release: () => void }> = []
  const pause: Pause = (ms, signal) =>
    new Promise<boolean>((resolve) => {
      signal.addEventListener("abort", () => resolve(false), { once: true })
      waits.push({ ms, signal, release: () => resolve(!signal.aborted) })
    })
  return { pause, waits }
}

function recordingSearch() {
  const calls: Array<{ query: string; signal: AbortSignal; reply: Deferred<readonly string[]> }> = []
  const search = (query: string, signal: AbortSignal) => {
    const reply = deferred<readonly string[]>()
    calls.push({ query, signal, reply })
    return reply.promise
  }
  return { search, calls }
}

const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0))

describe("createLatestSearch", () => {
  test("waits the debounce delay before it asks the engine", async () => {
    const timing = manualPause()
    const engine = recordingSearch()
    const latest = createLatestSearch({ delayMs: MENTION_SEARCH_DELAY_MS, search: engine.search, pause: timing.pause })

    const result = latest.run("src")
    await settle()
    expect(timing.waits.map((wait) => wait.ms)).toEqual([150])
    expect(engine.calls).toHaveLength(0)

    timing.waits[0]?.release()
    await settle()
    expect(engine.calls.map((call) => call.query)).toEqual(["src"])
    engine.calls[0]?.reply.resolve(["src/index.ts"])
    expect(await result).toEqual(["src/index.ts"])
  })

  test("keystrokes inside the delay send only the last query", async () => {
    const timing = manualPause()
    const engine = recordingSearch()
    const latest = createLatestSearch({ delayMs: 150, search: engine.search, pause: timing.pause })

    const first = latest.run("p")
    const second = latest.run("pa")
    const third = latest.run("pac")
    timing.waits.forEach((wait) => wait.release())
    await settle()

    expect(await first).toBeUndefined()
    expect(await second).toBeUndefined()
    expect(engine.calls.map((call) => call.query)).toEqual(["pac"])
    engine.calls[0]?.reply.resolve(["package.json"])
    expect(await third).toEqual(["package.json"])
  })

  test("a newer query aborts the request in flight and drops its late result", async () => {
    const timing = manualPause()
    const engine = recordingSearch()
    const latest = createLatestSearch({ delayMs: 150, search: engine.search, pause: timing.pause })

    const stale = latest.run("a")
    timing.waits[0]?.release()
    await settle()
    const fresh = latest.run("ab")
    timing.waits[1]?.release()
    await settle()

    expect(engine.calls.map((call) => call.query)).toEqual(["a", "ab"])
    expect(engine.calls[0]?.signal.aborted).toBe(true)
    expect(engine.calls[1]?.signal.aborted).toBe(false)

    engine.calls[1]?.reply.resolve(["ab.ts"])
    engine.calls[0]?.reply.resolve(["a.ts"])
    expect(await fresh).toEqual(["ab.ts"])
    expect(await stale).toBeUndefined()
  })

  test("a superseded request that fails is dropped, a current failure is raised", async () => {
    const timing = manualPause()
    const engine = recordingSearch()
    const latest = createLatestSearch({ delayMs: 150, search: engine.search, pause: timing.pause })

    const stale = latest.run("a")
    timing.waits[0]?.release()
    await settle()
    const current = latest.run("b")
    timing.waits[1]?.release()
    await settle()

    engine.calls[0]?.reply.reject(new Error("aborted"))
    engine.calls[1]?.reply.reject(new Error("engine down"))
    expect(await stale).toBeUndefined()
    await expect(current).rejects.toThrow("engine down")
  })

  test("cancel aborts the pending search", async () => {
    const timing = manualPause()
    const engine = recordingSearch()
    const latest = createLatestSearch({ delayMs: 150, search: engine.search, pause: timing.pause })

    const pending = latest.run("x")
    latest.cancel()
    expect(await pending).toBeUndefined()
    expect(engine.calls).toHaveLength(0)
  })
})

describe("pauseFor", () => {
  test("resolves true once the delay passes", async () => {
    expect(await pauseFor(1, new AbortController().signal)).toBe(true)
  })

  test("resolves false when aborted during the delay or before it starts", async () => {
    const during = new AbortController()
    const waiting = pauseFor(10_000, during.signal)
    during.abort()
    expect(await waiting).toBe(false)

    const before = new AbortController()
    before.abort()
    expect(await pauseFor(10_000, before.signal)).toBe(false)
  })
})
