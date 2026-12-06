export type BoundedCacheLimits = {
  maxEntries: number
  maxBytes: number
}

export type BoundedCache = {
  get: (key: string) => string | undefined
  set: (key: string, value: string) => void
  delete: (key: string) => void
  size: () => number
  bytes: () => number
}

const UTF16_BYTES_PER_CHAR = 2

export const estimateBytes = (value: string) => value.length * UTF16_BYTES_PER_CHAR

export function createBoundedCache(limits: BoundedCacheLimits): BoundedCache {
  const entries = new Map<string, string>()
  const usage = { bytes: 0 }

  const drop = (key: string) => {
    const existing = entries.get(key)
    if (existing === undefined) return
    usage.bytes -= estimateBytes(existing)
    entries.delete(key)
  }

  const overLimit = () => entries.size > limits.maxEntries || usage.bytes > limits.maxBytes

  const shrink = () => {
    while (overLimit()) {
      const eldest = entries.keys().next()
      if (eldest.done) return
      drop(eldest.value)
    }
  }

  const store = (key: string, value: string) => {
    drop(key)
    if (estimateBytes(value) > limits.maxBytes) return
    entries.set(key, value)
    usage.bytes += estimateBytes(value)
    shrink()
  }

  const read = (key: string) => {
    const hit = entries.get(key)
    if (hit === undefined) return undefined
    entries.delete(key)
    entries.set(key, hit)
    return hit
  }

  return {
    get: read,
    set: store,
    delete: drop,
    size: () => entries.size,
    bytes: () => usage.bytes,
  }
}
