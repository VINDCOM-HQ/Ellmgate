import { mock } from "bun:test"

type KeystoreHooks = {
  beforeLoad?: (id: string) => Promise<void>
  beforeStore?: (id: string) => Promise<void>
  afterRemove?: (id: string) => void
}

type KeystoreState = {
  readonly entries: Map<string, string>
  readonly operations: string[]
  readonly faults: { load: boolean; store: boolean; remove: boolean }
  readonly hooks: KeystoreHooks
}

const shared = globalThis as typeof globalThis & { __ellmgateTestMemoryKeystore?: KeystoreState }
const state: KeystoreState = (shared.__ellmgateTestMemoryKeystore ??= {
  entries: new Map<string, string>(),
  operations: [],
  faults: { load: false, store: false, remove: false },
  hooks: {},
})

export const memoryKeystore = state.entries
export const keystoreOperations = state.operations
export const keystoreFaults = state.faults
export const keystoreHooks = state.hooks

export function resetMemoryKeystore(): void {
  memoryKeystore.clear()
  keystoreOperations.length = 0
  keystoreFaults.load = false
  keystoreFaults.store = false
  keystoreFaults.remove = false
  keystoreHooks.beforeLoad = undefined
  keystoreHooks.beforeStore = undefined
  keystoreHooks.afterRemove = undefined
}

const keystore = {
  CredentialKeystore: {
    load: async (id: string) => {
      await keystoreHooks.beforeLoad?.(id)
      keystoreOperations.push(`load:${id}`)
      if (keystoreFaults.load) throw new Error("keystore unavailable")
      return memoryKeystore.get(id) ?? null
    },
    store: async (id: string, value: string) => {
      await keystoreHooks.beforeStore?.(id)
      keystoreOperations.push(`store:${id}`)
      if (keystoreFaults.store) throw new Error("keystore write failed")
      memoryKeystore.set(id, value)
    },
    remove: async (id: string) => {
      keystoreOperations.push(`remove:${id}`)
      if (keystoreFaults.remove) throw new Error("keystore remove failed")
      memoryKeystore.delete(id)
      keystoreHooks.afterRemove?.(id)
    },
    credentialId: (kind: string, tenantId: string, scope: string) =>
      `${kind}:${tenantId.replace(/[^A-Za-z0-9._-]/g, "_")}:${scope.replace(/[^A-Za-z0-9._-]/g, "_")}`,
    removeStale: async (previous: Set<string>, current: Set<string>) => {
      let removed = 0
      for (const id of previous) {
        if (current.has(id)) continue
        memoryKeystore.delete(id)
        removed += 1
      }
      return removed
    },
  },
}

mock.module("../../src/security/credential-keystore", () => keystore)
mock.module("@vindcom/platform-core/security/credential-keystore", () => keystore)
