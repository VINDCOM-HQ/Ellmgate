import { createEffect, createRoot, getOwner, onCleanup, runWithOwner, type Owner } from "solid-js"
import { createStore, type SetStoreFunction, type Store } from "solid-js/store"
import type { VcsState } from "@ellmgate-ai/sdk"
import { StoreScope, createStoredState } from "@/utils/stored-state"
import {
  DIR_IDLE_TTL_MS,
  MAX_DIR_STORES,
  type ChildOptions,
  type PersistedSlot,
  type ProjectMeta,
  type State,
} from "./types"
import { canDisposeDirectory, pickDirectoriesToEvict } from "./eviction"
import { createDirectoryState, createPinCounter, mergeProjectMeta } from "./directory-state"

export type DirectoryStore = [Store<State>, SetStoreFunction<State>]

type DirectoryCaches = {
  vcs: PersistedSlot<VcsState | undefined>
  meta: PersistedSlot<ProjectMeta | undefined>
  icon: PersistedSlot<string | undefined>
}

type Entry = {
  store: DirectoryStore
  caches: DirectoryCaches
  dispose: () => void
}

type ManagerInput = {
  owner: Owner
  onCountChanged: (activeDirectoryStores: number) => void
  onEvicted: () => void
  isBusy: (directory: string) => boolean
  onBootstrap: (directory: string) => void
  onDispose: (directory: string) => void
}

function openSlot<T>(owner: Owner, directory: string, key: string, initial: T): PersistedSlot<T> {
  const opened = runWithOwner(owner, () =>
    createStoredState(StoreScope.workspace(directory, key), createStore({ value: initial })),
  )
  if (!opened) throw new Error(`Unable to open the ${key} cache for ${directory}`)
  const [store, setStore, , ready] = opened
  return { store, setStore, ready }
}

function openCaches(owner: Owner, directory: string): DirectoryCaches {
  return {
    vcs: openSlot<VcsState | undefined>(owner, directory, "vcs", undefined),
    meta: openSlot<ProjectMeta | undefined>(owner, directory, "project", undefined),
    icon: openSlot<string | undefined>(owner, directory, "icon", undefined),
  }
}

function mountStore(caches: DirectoryCaches) {
  return createRoot((dispose) => {
    const store = createStore<State>(
      createDirectoryState({
        localMeta: caches.meta.store.value,
        iconOverride: caches.icon.store.value,
        repo: caches.vcs.store.value,
      }),
    )
    const [, setStore] = store
    createEffect(() => {
      if (!caches.vcs.ready()) return
      const remembered = caches.vcs.store.value
      if (remembered?.branch) setStore("repo", (current) => current ?? remembered)
    })
    createEffect(() => setStore("localMeta", caches.meta.store.value))
    createEffect(() => setStore("iconOverride", caches.icon.store.value))
    return { store, dispose }
  })
}

export function createChildStoreManager(input: ManagerInput) {
  const entries = new Map<string, Entry>()
  const lastAccess = new Map<string, { lastAccessAt: number }>()
  const pins = createPinCounter()
  const ownerClaims = new WeakMap<Owner, Set<string>>()

  const directories = () => [...entries.keys()]
  const reportCount = () => input.onCountChanged(entries.size)

  function release(directory: string) {
    const allowed = canDisposeDirectory({
      directory,
      hasStore: entries.has(directory),
      pinned: pins.has(directory),
      booting: input.isBusy(directory),
      loadingSessions: false,
    })
    if (!allowed) return false
    const entry = entries.get(directory)
    entries.delete(directory)
    lastAccess.delete(directory)
    entry?.dispose()
    input.onDispose(directory)
    reportCount()
    return true
  }

  function evictStale() {
    if (entries.size === 0) return
    const stores = directories()
    const victims = pickDirectoriesToEvict({
      stores,
      state: lastAccess,
      pins: new Set(stores.filter((directory) => pins.has(directory))),
      max: MAX_DIR_STORES,
      ttl: DIR_IDLE_TTL_MS,
      now: Date.now(),
    })
    victims.filter(release).forEach(() => input.onEvicted())
  }

  function touch(directory: string) {
    if (!directory) return
    lastAccess.set(directory, { lastAccessAt: Date.now() })
    evictStale()
  }

  function pin(directory: string) {
    if (!directory) return
    pins.add(directory)
    touch(directory)
  }

  function unpin(directory: string) {
    if (!directory) return
    if (pins.release(directory)) evictStale()
  }

  function claimForCurrentOwner(directory: string) {
    const owner = getOwner()
    if (!owner || owner === input.owner) return
    const claimed = ownerClaims.get(owner) ?? new Set<string>()
    if (claimed.has(directory)) return
    ownerClaims.set(owner, new Set([...claimed, directory]))
    pin(directory)
    onCleanup(() => {
      const remaining = [...(ownerClaims.get(owner) ?? [])].filter((entry) => entry !== directory)
      if (remaining.length > 0) ownerClaims.set(owner, new Set(remaining))
      else ownerClaims.delete(owner)
      unpin(directory)
    })
  }

  function ensure(directory: string): Entry {
    const existing = entries.get(directory)
    if (existing) {
      touch(directory)
      return existing
    }
    const caches = openCaches(input.owner, directory)
    const mounted = runWithOwner(input.owner, () => mountStore(caches))
    if (!mounted) throw new Error(`Unable to create the store for ${directory}`)
    const entry = { store: mounted.store, caches, dispose: mounted.dispose }
    entries.set(directory, entry)
    reportCount()
    touch(directory)
    return entry
  }

  function child(directory: string, options: ChildOptions = {}) {
    const entry = ensure(directory)
    claimForCurrentOwner(directory)
    const wantsBootstrap = options.bootstrap ?? true
    if (wantsBootstrap && entry.store[0].status === "loading") input.onBootstrap(directory)
    return entry.store
  }

  function setProjectMeta(directory: string, patch: ProjectMeta) {
    const entry = ensure(directory)
    const [store, setStore] = entry.store
    const next = mergeProjectMeta(store.localMeta, patch)
    entry.caches.meta.setStore("value", next)
    setStore("localMeta", next)
  }

  function setProjectIcon(directory: string, value: string | undefined) {
    const entry = ensure(directory)
    const [store, setStore] = entry.store
    if (store.iconOverride === value) return
    entry.caches.icon.setStore("value", value)
    setStore("iconOverride", value)
  }

  return {
    directories,
    get: (directory: string) => entries.get(directory)?.store,
    vcs: (directory: string) => entries.get(directory)?.caches.vcs,
    ensure: (directory: string) => ensure(directory).store,
    child,
    setProjectMeta,
    setProjectIcon,
    touch,
    pin,
    unpin,
    release,
  }
}
