import type { AsyncStorage } from "@solid-primitives/storage"
import type { KeyValueBackend } from "./kv-backend"

export type FlushableStorage = AsyncStorage & { flush: () => Promise<void> }

type Removal = null
type StagedValue = string | Removal

export const WRITE_DELAY_MS = 250

const ignore = () => undefined

async function applyStaged(backend: KeyValueBackend, key: string, value: StagedValue): Promise<void> {
  const write = value === null ? backend.delete(key) : backend.set(key, value)
  await write.catch(ignore)
}

function drain(staged: Map<string, StagedValue>): Array<[string, StagedValue]> {
  const snapshot = [...staged.entries()]
  staged.clear()
  return snapshot
}

export function deferredStorage(backend: () => Promise<KeyValueBackend>, delayMs = WRITE_DELAY_MS): FlushableStorage {
  const staged = new Map<string, StagedValue>()
  const state: { timer?: ReturnType<typeof setTimeout>; running?: Promise<void> } = {}

  const persist = async () => {
    const target = await backend()
    while (staged.size > 0) {
      for (const [key, value] of drain(staged)) await applyStaged(target, key, value)
    }
  }

  const flush = () => {
    state.running ??= persist().finally(() => {
      state.running = undefined
    })
    return state.running
  }

  const stage = (key: string, value: StagedValue) => {
    staged.set(key, value)
    if (state.timer) return
    state.timer = setTimeout(() => {
      state.timer = undefined
      void flush()
    }, delayMs)
  }

  const read = async (key: string) => {
    if (staged.has(key)) return staged.get(key) ?? null
    const value = await (await backend()).get(key).catch(() => null)
    return value ?? null
  }

  const size = async () => (await backend()).length().catch(() => 0)

  const storage: FlushableStorage = {
    flush,
    getItem: read,
    setItem: async (key: string, value: string) => stage(key, value),
    removeItem: async (key: string) => stage(key, null),
    clear: async () => {
      staged.clear()
      await (await backend()).clear().catch(ignore)
    },
    key: async (index: number) => {
      const names = await (await backend()).keys().catch((): string[] => [])
      return names[index]
    },
    getLength: size,
    get length() {
      return size()
    },
  }
  return storage
}
