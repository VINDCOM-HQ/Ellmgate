import { backendResolver, type KeyValueBackend } from "./kv-backend"
import { deferredStorage, type FlushableStorage } from "./deferred-storage"

export const DEFAULT_STORE_FILE = "default.dat"

export type StorageRegistry = {
  open: (name?: string) => FlushableStorage
  flushAll: () => Promise<void>
}

export function storageRegistry(openBackend: (name: string) => Promise<KeyValueBackend>): StorageRegistry {
  const resolve = backendResolver(openBackend)
  const handles = new Map<string, FlushableStorage>()

  const open = (name = DEFAULT_STORE_FILE) => {
    const existing = handles.get(name)
    if (existing) return existing
    const created = deferredStorage(() => resolve(name))
    handles.set(name, created)
    return created
  }

  const flushAll = async () => {
    await Promise.all([...handles.values()].map((handle) => handle.flush().catch(() => undefined)))
  }

  return { open, flushAll }
}
