const REGISTRY = Symbol.for("ellmgate.admin-console.process-singletons")

type Registry = Map<string, unknown>

type RegistryHolder = typeof globalThis & { [REGISTRY]?: Registry }

function registry(): Registry {
  const holder: RegistryHolder = globalThis
  const existing = holder[REGISTRY]
  if (existing) return existing
  const created: Registry = new Map()
  holder[REGISTRY] = created
  return created
}

export namespace ProcessSingleton {
  export function get<T>(key: string, create: () => T): T {
    const store = registry()
    if (store.has(key)) return store.get(key) as T
    const value = create()
    store.set(key, value)
    return value
  }

  export function claimOnce(key: string): boolean {
    const store = registry()
    if (store.has(key)) return false
    store.set(key, true)
    return true
  }

  export function forget(key: string): void {
    registry().delete(key)
  }
}
