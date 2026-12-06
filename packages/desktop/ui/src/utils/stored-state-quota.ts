const QUOTA_NAMES = new Set(["QuotaExceededError", "NS_ERROR_DOM_QUOTA_REACHED", "QUOTA_EXCEEDED_ERR"])
const QUOTA_CODES = new Set([22, 1014])
const QUOTA_PATTERN = /quota/i

type ErrorShape = { name?: unknown; code?: unknown; message?: unknown }

function isDomQuota(error: DOMException) {
  return QUOTA_NAMES.has(error.name) || QUOTA_CODES.has(error.code)
}

function isShapedQuota(shape: ErrorShape) {
  const name = typeof shape.name === "string" ? shape.name : undefined
  if (name && (QUOTA_NAMES.has(name) || QUOTA_PATTERN.test(name))) return true
  if (typeof shape.code === "number" && QUOTA_CODES.has(shape.code)) return true
  return typeof shape.message === "string" && QUOTA_PATTERN.test(shape.message)
}

export function isQuotaError(error: unknown): boolean {
  if (typeof DOMException !== "undefined" && error instanceof DOMException) return isDomQuota(error)
  if (typeof error !== "object" || error === null) return false
  return isShapedQuota(error)
}

type WritableStore = Pick<Storage, "length" | "key" | "getItem" | "setItem" | "removeItem">

function attempt(action: () => void): boolean {
  try {
    action()
    return true
  } catch (error) {
    if (isQuotaError(error)) return false
    throw error
  }
}

function evictionCandidates(store: WritableStore, prefix: string, keep: string) {
  const names = Array.from({ length: store.length }, (_, index) => store.key(index))
  return names
    .filter((name): name is string => !!name && name.startsWith(prefix) && name !== keep)
    .map((name) => ({ name, size: store.getItem(name)?.length ?? 0 }))
    .toSorted((left, right) => right.size - left.size)
}

export function writeWithEviction(
  store: WritableStore,
  key: string,
  value: string,
  evictablePrefix: string,
  onEvict: (name: string) => void = () => undefined,
): boolean {
  if (attempt(() => store.setItem(key, value))) return true

  const replaced = attempt(() => {
    store.removeItem(key)
    store.setItem(key, value)
  })
  if (replaced) return true

  return evictionCandidates(store, evictablePrefix, key).some((candidate) => {
    store.removeItem(candidate.name)
    onEvict(candidate.name)
    return attempt(() => store.setItem(key, value))
  })
}
