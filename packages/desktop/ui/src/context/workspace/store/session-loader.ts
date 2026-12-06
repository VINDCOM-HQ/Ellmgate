import { reconcile } from "solid-js/store"
import type { AgentSession } from "@ellmgate-ai/sdk"
import type { DirectoryStore } from "./child-store"
import { estimateRootSessionTotal, loadRootSessionsWithFallback } from "./session-load"
import { trimSessions } from "./session-trim"
import { SESSION_RECENT_LIMIT, type RootLoadArgs } from "./types"
import { newestFirst } from "./utils"

type LoaderInput = {
  open: (directory: string) => DirectoryStore
  pin: (directory: string) => void
  unpin: (directory: string) => void
  list: (query: Parameters<RootLoadArgs["list"]>[0], directory: string) => ReturnType<RootLoadArgs["list"]>
  onFallback: () => void
  onFailure: (directory: string, error: Error) => void
}

export function liveRoots(sessions: readonly (AgentSession | null | undefined)[]) {
  return sessions.filter((session): session is AgentSession => !!session?.id && !session.archivedAt).sort(newestFirst)
}

export function createSessionLoader(input: LoaderInput) {
  const inflight = new Map<string, Promise<void>>()
  const loadedLimit = new Map<string, number>()

  function retrimOnly([store, setStore]: DirectoryStore) {
    const next = trimSessions(store.session, { limit: store.limit, permission: store.permission })
    if (next.length !== store.session.length) setStore("session", reconcile(next, { key: "id" }))
  }

  async function fetchRoots(directory: string, [store, setStore]: DirectoryStore) {
    const requested = Math.max(store.limit + SESSION_RECENT_LIMIT, SESSION_RECENT_LIMIT)
    const result = await loadRootSessionsWithFallback({
      directory,
      limit: requested,
      list: (query) => input.list(query, directory),
      onFallback: input.onFallback,
    })
    const roots = liveRoots(result.data ?? [])
    const limit = store.limit
    const children = store.session.filter((session) => !!session.parentId)
    const kept = trimSessions([...roots, ...children], { limit, permission: store.permission })
    setStore(
      "sessionTotal",
      estimateRootSessionTotal({ count: roots.length, limit: result.limit, limited: result.limited }),
    )
    setStore("session", reconcile(kept, { key: "id" }))
    loadedLimit.set(directory, limit)
  }

  function load(directory: string) {
    const running = inflight.get(directory)
    if (running) return running
    input.pin(directory)
    const target = input.open(directory)
    const known = loadedLimit.get(directory)
    if (known !== undefined && known >= target[0].limit) {
      retrimOnly(target)
      input.unpin(directory)
      return Promise.resolve()
    }
    const task = fetchRoots(directory, target).catch((error: Error) => input.onFailure(directory, error))
    inflight.set(directory, task)
    void task.finally(() => {
      inflight.delete(directory)
      input.unpin(directory)
    })
    return task
  }

  return {
    load,
    isLoading: (directory: string) => inflight.has(directory),
    forget: (directory: string) => loadedLimit.delete(directory),
  }
}
