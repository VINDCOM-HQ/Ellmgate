import type { Accessor } from "solid-js"

export function claimPaneKey(key: string, touch: (key: string) => void, seed: (key: string) => void) {
  touch(key)
  seed(key)
  return key
}

export function createPaneKeyReader(sessionKey: string | Accessor<string>, ensure: (key: string) => void) {
  const resolve = typeof sessionKey === "function" ? sessionKey : () => sessionKey
  return () => {
    const current = resolve()
    ensure(current)
    return current
  }
}

export type PruneInput = {
  keep?: string
  max: number
  used: Map<string, number>
  view: string[]
  tabs: string[]
}

export function pickPaneKeysToDrop(input: PruneInput): string[] {
  const keep = input.keep
  if (!keep) return []
  const known = [...new Set([...input.view, ...input.tabs])]
  if (known.length <= input.max) return []
  const weight = (key: string) => (key === keep ? Number.POSITIVE_INFINITY : (input.used.get(key) ?? 0))
  return known
    .map((key, position) => ({ key, position, weight: weight(key) }))
    .toSorted((left, right) => {
      if (left.weight !== right.weight) return left.weight > right.weight ? -1 : 1
      return left.position - right.position
    })
    .slice(input.max)
    .map((entry) => entry.key)
}

export type PaneKeyParts = { dir: string; session?: string }

export function splitPaneKey(key: string): PaneKeyParts | undefined {
  const [dir, session] = key.split("/")
  if (!dir) return undefined
  return session ? { dir, session } : { dir }
}

export const SCOPED_STORE_KEYS: readonly string[] = ["terminal", "file-view"]
