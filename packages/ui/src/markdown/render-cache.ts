export type CachedRender = { readonly fingerprint: string; readonly html: string }

export function createRenderCache(capacity: number) {
  const entries = new Map<string, CachedRender>()

  const remember = (key: string, entry: CachedRender) => {
    entries.delete(key)
    entries.set(key, entry)
    while (entries.size > capacity) {
      const oldest = entries.keys().next().value
      if (oldest === undefined) break
      entries.delete(oldest)
    }
  }

  const recall = (key: string, fingerprint: string): string | undefined => {
    const entry = entries.get(key)
    if (!entry || entry.fingerprint !== fingerprint) return undefined
    remember(key, entry)
    return entry.html
  }

  return { remember, recall, size: () => entries.size }
}
