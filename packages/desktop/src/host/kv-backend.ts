type Pending<T> = Promise<T>

export type KeyValueBackend = {
  readonly get: (key: string) => Pending<string | null | undefined>
  readonly set: (key: string, value: string) => Pending<unknown>
  readonly delete: (key: string) => Pending<unknown>
  readonly clear: () => Pending<unknown>
  readonly keys: () => Pending<string[]>
  readonly length: () => Pending<number>
}

export function inMemoryBackend(): KeyValueBackend {
  const entries = new Map<string, string>()
  return {
    get: async (key) => entries.get(key),
    set: async (key, value) => entries.set(key, value),
    delete: async (key) => entries.delete(key),
    clear: async () => entries.clear(),
    keys: async () => [...entries.keys()],
    length: async () => entries.size,
  }
}

export function backendResolver(open: (name: string) => Promise<KeyValueBackend>) {
  const opened = new Map<string, Promise<KeyValueBackend>>()
  return (name: string): Promise<KeyValueBackend> => {
    const known = opened.get(name)
    if (known) return known
    const next = open(name).catch(() => inMemoryBackend())
    opened.set(name, next)
    return next
  }
}
