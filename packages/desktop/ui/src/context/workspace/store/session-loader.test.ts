import { describe, expect, test } from "bun:test"
import { createStore } from "solid-js/store"
import { type AgentSession, timestampOf } from "@ellmgate-ai/sdk"
import { createDirectoryState } from "./directory-state"
import { createSessionLoader, liveRoots } from "./session-loader"
import type { DirectoryStore } from "./child-store"

const now = Date.now()
const session = (id: string, extra: Partial<AgentSession> = {}) =>
  ({ id, createdAt: timestampOf(now), updatedAt: timestampOf(now), ...extra }) as AgentSession

function harness(list: (query: { limit?: number }) => Promise<{ data?: { data: AgentSession[] } }>) {
  const store: DirectoryStore = createStore(
    createDirectoryState({ localMeta: undefined, iconOverride: undefined, repo: undefined }),
  )
  const log = { pins: 0, unpins: 0, fallbacks: 0, failures: [] as string[], queries: [] as (number | undefined)[] }
  const loader = createSessionLoader({
    open: () => store,
    pin: () => void (log.pins += 1),
    unpin: () => void (log.unpins += 1),
    list: (query) => {
      log.queries.push(query.limit)
      return list(query)
    },
    onFallback: () => void (log.fallbacks += 1),
    onFailure: (_, error) => void log.failures.push(error.message),
  })
  return { store, log, loader }
}

describe("liveRoots", () => {
  test("drops archived and empty rows and sorts", () => {
    const rows = [
      session("a", { createdAt: timestampOf(now - 10) }),
      session("b"),
      session("c", { createdAt: timestampOf(1), updatedAt: timestampOf(1), archivedAt: timestampOf(2) }),
      null,
    ]
    expect(liveRoots(rows).map((s) => s.id)).toEqual(["b", "a"])
  })
})

describe("createSessionLoader", () => {
  test("loads roots with a widened limit and records the total", async () => {
    const { store, log, loader } = harness(async () => ({
      data: { data: [session("a", { createdAt: timestampOf(now - 10) }), session("b")] },
    }))
    await loader.load("/dir")
    expect(log.queries).toEqual([55])
    expect(store[0].session.map((s) => s.id)).toEqual(["b", "a"])
    expect(store[0].sessionTotal).toBe(2)
    expect(log.pins).toBe(1)
    expect(log.unpins).toBe(1)
  })

  test("deduplicates concurrent loads and skips refetch at the same limit", async () => {
    const { log, loader } = harness(async () => ({ data: { data: [] } }))
    const first = loader.load("/dir")
    expect(loader.load("/dir")).toBe(first)
    expect(loader.isLoading("/dir")).toBe(true)
    await first
    await loader.load("/dir")
    expect(log.queries).toEqual([55])
    loader.forget("/dir")
    await loader.load("/dir")
    expect(log.queries).toEqual([55, 55])
  })

  test("reports failures without throwing", async () => {
    const { log, loader } = harness(async () => {
      throw new Error("down")
    })
    await loader.load("/dir")
    expect(log.fallbacks).toBe(1)
    expect(log.failures).toEqual(["down"])
  })
})
