export type OwnedValue<T> = {
  value: T
  dispose: VoidFunction
}

export function createSessionCache<T>(limit: number) {
  const entries = new Map<string, OwnedValue<T>>()

  const evictOverflow = () => {
    for (const [key, entry] of entries) {
      if (entries.size <= limit) return
      entry.dispose()
      entries.delete(key)
    }
  }

  const obtain = (key: string, create: () => OwnedValue<T>): T => {
    const hit = entries.get(key)
    if (hit) {
      entries.delete(key)
      entries.set(key, hit)
      return hit.value
    }
    const fresh = create()
    entries.set(key, fresh)
    evictOverflow()
    return fresh.value
  }

  const clear = () => {
    for (const entry of entries.values()) entry.dispose()
    entries.clear()
  }

  return {
    obtain,
    clear,
    keys: () => [...entries.keys()],
  }
}
