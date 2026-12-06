import { describe, expect, test } from "bun:test"
import { isTransientNetworkFailure, withBackoff } from "./backoff"

function scriptedTask<T>(failures: readonly unknown[], result: T) {
  const counter = { runs: 0 }
  const task = async () => {
    const failure = failures[counter.runs]
    counter.runs += 1
    if (failure !== undefined) throw failure
    return result
  }
  return { task, counter }
}

describe("isTransientNetworkFailure", () => {
  test("recognises browser, mobile and socket network failures", () => {
    const transient = [
      new TypeError("Failed to fetch"),
      new TypeError("Load failed"),
      new TypeError("Network request failed"),
      new Error("The network connection was lost."),
      new Error("socket hang up"),
      "connect ECONNREFUSED 127.0.0.1:4096",
      "read ECONNRESET",
      new Error("ETIMEDOUT"),
    ]
    transient.forEach((failure) => expect(isTransientNetworkFailure(failure)).toBe(true))
  })

  test("rejects other failures and empty values", () => {
    expect(isTransientNetworkFailure(new Error("bad request"))).toBe(false)
    expect(isTransientNetworkFailure(undefined)).toBe(false)
    expect(isTransientNetworkFailure("")).toBe(false)
  })
})

describe("withBackoff", () => {
  test("returns the first success without retrying", async () => {
    const { task, counter } = scriptedTask([], "ok")
    expect(await withBackoff(task)).toBe("ok")
    expect(counter.runs).toBe(1)
  })

  test("retries transient network failures", async () => {
    const { task, counter } = scriptedTask([new Error("Failed to fetch"), new TypeError("Load failed")], 7)
    expect(await withBackoff(task, { firstWaitMs: 1 })).toBe(7)
    expect(counter.runs).toBe(3)
  })

  test("retries transient failures thrown as strings", async () => {
    const { task, counter } = scriptedTask(["read ECONNRESET"], true)
    expect(await withBackoff(task, { firstWaitMs: 1 })).toBe(true)
    expect(counter.runs).toBe(2)
  })

  test("rethrows other failures at once", async () => {
    const { task, counter } = scriptedTask([new Error("bad request")], 1)
    await expect(withBackoff(task, { firstWaitMs: 1 })).rejects.toThrow("bad request")
    expect(counter.runs).toBe(1)
  })

  test("stops after the allowed tries and rethrows the last failure", async () => {
    const failures = [new Error("socket hang up 1"), new Error("socket hang up 2")]
    const { task, counter } = scriptedTask(failures, 1)
    await expect(withBackoff(task, { tries: 2, firstWaitMs: 1 })).rejects.toBe(failures[1])
    expect(counter.runs).toBe(2)
  })

  test("uses a caller supplied retry test", async () => {
    const { task, counter } = scriptedTask([new Error("busy"), new Error("busy")], "done")
    const isBusy = (failure: unknown) => failure instanceof Error && failure.message === "busy"
    expect(await withBackoff(task, { firstWaitMs: 1, shouldRetry: isBusy })).toBe("done")
    expect(counter.runs).toBe(3)
  })

  test("grows the wait and caps it at the longest wait", async () => {
    const { task } = scriptedTask([new Error("etimedout"), new Error("etimedout")], 1)
    const started = Date.now()
    await withBackoff(task, { firstWaitMs: 20, growth: 10, longestWaitMs: 40 })
    const elapsed = Date.now() - started
    expect(elapsed).toBeGreaterThanOrEqual(55)
    expect(elapsed).toBeLessThan(1000)
  })
})
