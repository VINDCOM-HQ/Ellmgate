import type { WorkspaceFileContent } from "@ellmgate-ai/sdk"

type Limits = { entries: number; bytes: number; ttlMs: number }

type Slot = { bytes: number; touchedAt: number }

const DEFAULT_LIMITS: Limits = { entries: 40, bytes: 20 * 1024 * 1024, ttlMs: 30 * 60_000 }

const UTF16_BYTES = 2

export function approxBytes(content: WorkspaceFileContent) {
  const hunkChars = (content.patch?.hunks ?? [])
    .flatMap((hunk) => hunk.lines)
    .reduce((sum, line) => sum + line.length, 0)
  return (content.content.length + (content.diff?.length ?? 0) + hunkChars) * UTF16_BYTES
}

export function createContentLru(limits: Limits = DEFAULT_LIMITS, clock: () => number = Date.now) {
  const slots = new Map<string, Slot>()
  const totals = { bytes: 0 }

  const drop = (path: string) => {
    const slot = slots.get(path)
    if (!slot) return
    slots.delete(path)
    totals.bytes -= slot.bytes
  }

  const put = (path: string, bytes: number) => {
    drop(path)
    slots.set(path, { bytes, touchedAt: clock() })
    totals.bytes += bytes
  }

  const touch = (path: string, bytes?: number) => {
    const known = slots.get(path)
    if (!known && bytes === undefined) return
    put(path, bytes ?? known?.bytes ?? 0)
  }

  const overBudget = () => slots.size > limits.entries || totals.bytes > limits.bytes

  const expire = (keep: ReadonlySet<string>, onEvict: (path: string) => void) => {
    const cutoff = clock() - limits.ttlMs
    const stale = [...slots].filter(([path, slot]) => slot.touchedAt <= cutoff && !keep.has(path)).map(([path]) => path)
    stale.forEach((path) => {
      drop(path)
      onEvict(path)
    })
  }

  const evict = (keep: ReadonlySet<string> | undefined, onEvict: (path: string) => void) => {
    const protectedPaths = keep ?? new Set<string>()
    expire(protectedPaths, onEvict)
    while (overBudget()) {
      const oldest = slots.keys().next().value
      if (!oldest) return
      if (protectedPaths.has(oldest)) {
        touch(oldest)
        if (slots.size <= protectedPaths.size) return
        continue
      }
      drop(oldest)
      onEvict(oldest)
    }
  }

  return {
    put,
    touch,
    drop,
    evict,
    has: (path: string) => slots.has(path),
    reset() {
      slots.clear()
      totals.bytes = 0
    },
    totalBytes: () => totals.bytes,
    size: () => slots.size,
  }
}

const shared = createContentLru()

export function evictContentLru(keep: Set<string> | undefined, evict: (path: string) => void) {
  shared.evict(keep, evict)
}

export function resetFileContentLru() {
  shared.reset()
}

export function setFileContentBytes(path: string, bytes: number) {
  shared.put(path, bytes)
}

export function removeFileContentBytes(path: string) {
  shared.drop(path)
}

export function touchFileContent(path: string, bytes?: number) {
  shared.touch(path, bytes)
}

export function getFileContentBytesTotal() {
  return shared.totalBytes()
}

export function getFileContentEntryCount() {
  return shared.size()
}

export function hasFileContent(path: string) {
  return shared.has(path)
}
