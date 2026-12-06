import type { SyncStorage } from "@solid-primitives/storage"
import { createBoundedCache, type BoundedCache } from "./stored-state-cache"
import { writeWithEviction } from "./stored-state-quota"

export const OWNED_KEY_PREFIX = "ellmgate."

type BackendDeps = {
  store: () => Storage
  cache: BoundedCache
  evictablePrefix: string
}

export type LocalBackend = {
  direct: () => SyncStorage
  namespaced: (namespace: string) => SyncStorage
  isDegraded: () => boolean
}

export function createLocalBackend(deps: BackendDeps): LocalBackend {
  const health = { degraded: false }

  const guard = <T>(action: () => T, onFailure: T): T => {
    try {
      return action()
    } catch {
      health.degraded = true
      return onFailure
    }
  }

  const read = (name: string) => {
    const remembered = deps.cache.get(name)
    if (health.degraded && remembered !== undefined) return remembered
    const persisted = guard(() => deps.store().getItem(name), null)
    if (persisted === null) return remembered ?? null
    deps.cache.set(name, persisted)
    return persisted
  }

  const save = (name: string, value: string) => {
    deps.cache.set(name, value)
    if (health.degraded) return
    const stored = guard(
      () => writeWithEviction(deps.store(), name, value, deps.evictablePrefix, deps.cache.delete),
      false,
    )
    deps.cache.set(name, value)
    if (!stored) health.degraded = true
  }

  const erase = (name: string) => {
    deps.cache.delete(name)
    if (health.degraded) return
    guard(() => deps.store().removeItem(name), undefined)
  }

  const adapter = (toName: (key: string) => string): SyncStorage => ({
    getItem: (key) => read(toName(key)),
    setItem: (key, value) => save(toName(key), value),
    removeItem: (key) => erase(toName(key)),
  })

  return {
    direct: () => adapter((key) => key),
    namespaced: (namespace) => adapter((key) => `${namespace}:${key}`),
    isDegraded: () => health.degraded,
  }
}

const MAX_CACHED_ENTRIES = 500
const MAX_CACHED_BYTES = 8 * 1024 * 1024

export const localBackend = createLocalBackend({
  store: () => localStorage,
  cache: createBoundedCache({ maxEntries: MAX_CACHED_ENTRIES, maxBytes: MAX_CACHED_BYTES }),
  evictablePrefix: OWNED_KEY_PREFIX,
})
