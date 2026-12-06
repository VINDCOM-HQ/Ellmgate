const SCHEME = /^https?:\/\//
const TRAILING_SLASHES = /\/+$/
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1"])

export type StoredProject = { worktree: string; expanded: boolean }

export function normalizeServerUrl(input: string) {
  const trimmed = input.trim()
  if (!trimmed) return undefined
  const absolute = SCHEME.test(trimmed) ? trimmed : `http://${trimmed}`
  return absolute.replace(TRAILING_SLASHES, "")
}

export function serverDisplayName(url: string) {
  return url ? url.replace(SCHEME, "").replace(TRAILING_SLASHES, "") : ""
}

export function projectBucket(url: string) {
  if (!url) return ""
  const [host] = url.replace(SCHEME, "").split(":")
  return LOOPBACK_HOSTS.has(host ?? "") ? "local" : url
}

export function withProjectOpened(list: readonly StoredProject[], worktree: string) {
  if (list.some((entry) => entry.worktree === worktree)) return undefined
  return [{ worktree, expanded: true }, ...list]
}

export function withProjectMoved(list: readonly StoredProject[], worktree: string, target: number) {
  const from = list.findIndex((entry) => entry.worktree === worktree)
  if (from === -1 || from === target) return undefined
  const moving = list[from]!
  const rest = list.filter((_, index) => index !== from)
  return [...rest.slice(0, target), moving, ...rest.slice(target)]
}

export function serverAfterRemoval(input: {
  list: readonly string[]
  active: string
  removed: string
  fallback?: string
}) {
  if (input.active !== input.removed) return input.active
  return input.list.find((url) => url !== input.removed) ?? input.fallback ?? ""
}
