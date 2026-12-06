import { describe, expect, test } from "bun:test"
import { createRefreshQueue } from "./queue"

const waitFor = async (predicate: () => boolean) => {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (predicate()) return
    await new Promise<void>((resolve) => setTimeout(resolve, 1))
  }
}

const createHarness = (input?: { paused?: () => boolean; directories?: () => readonly string[] }) => {
  const calls = { bootstraps: 0, instances: [] as string[] }
  const queue = createRefreshQueue({
    paused: input?.paused ?? (() => false),
    bootstrap: async () => {
      calls.bootstraps += 1
    },
    bootstrapInstance: (directory) => {
      calls.instances.push(directory)
    },
    directories: input?.directories ?? (() => []),
  })
  return { calls, queue }
}

describe("createRefreshQueue", () => {
  test("refresh bootstraps the global store and every known child directory", async () => {
    const { calls, queue } = createHarness({ directories: () => ["/one", "/two", "/three"] })

    queue.refresh()
    await waitFor(() => calls.bootstraps === 1 && calls.instances.length === 3)
    queue.dispose()

    expect(calls.bootstraps).toBe(1)
    expect([...calls.instances].sort()).toEqual(["/one", "/three", "/two"])
  })

  test("refresh with no known directories only bootstraps the global store", async () => {
    const { calls, queue } = createHarness()

    queue.refresh()
    await waitFor(() => calls.bootstraps === 1)
    queue.dispose()

    expect(calls.bootstraps).toBe(1)
    expect(calls.instances).toEqual([])
  })

  test("refresh while paused defers all work until resumed", async () => {
    let paused = true
    const { calls, queue } = createHarness({
      paused: () => paused,
      directories: () => ["/one"],
    })

    queue.refresh()
    await new Promise<void>((resolve) => setTimeout(resolve, 10))
    expect(calls.bootstraps).toBe(0)
    expect(calls.instances).toEqual([])

    paused = false
    queue.refresh()
    await waitFor(() => calls.bootstraps === 1 && calls.instances.length === 1)
    queue.dispose()

    expect(calls.bootstraps).toBe(1)
    expect(calls.instances).toEqual(["/one"])
  })

  test("push bootstraps a single directory without a global bootstrap", async () => {
    const { calls, queue } = createHarness({ directories: () => ["/one"] })

    queue.push("/solo")
    await waitFor(() => calls.instances.length === 1)
    queue.dispose()

    expect(calls.bootstraps).toBe(0)
    expect(calls.instances).toEqual(["/solo"])
  })

  test("clear removes a directory queued by refresh", async () => {
    const { calls, queue } = createHarness({ directories: () => ["/keep", "/drop"] })

    queue.refresh()
    queue.clear("/drop")
    await waitFor(() => calls.bootstraps === 1 && calls.instances.length === 1)
    queue.dispose()

    expect(calls.instances).toEqual(["/keep"])
  })
})
