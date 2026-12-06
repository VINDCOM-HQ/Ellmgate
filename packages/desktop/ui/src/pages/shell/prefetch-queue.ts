export type Ordered = { id: string; order: number }

const byOrder = (left: Ordered, right: Ordered) =>
  left.order - right.order || (left.id === right.id ? 0 : left.id < right.id ? -1 : 1)

export function mergeByOrder<T extends Ordered>(
  existing: readonly (T | undefined)[],
  incoming: readonly (T | undefined)[],
) {
  const present = (item: T | undefined): item is T => !!item?.id
  const merged = new Map<string, T>(
    [...existing.filter(present), ...incoming.filter(present)].map((item) => [item.id, item]),
  )
  return [...merged.values()].sort(byOrder)
}

export type PrefetchQueue = {
  inflight: Set<string>
  pending: string[]
  queued: Set<string>
  running: number
}

export const emptyQueue = (): PrefetchQueue => ({ inflight: new Set(), pending: [], queued: new Set(), running: 0 })

export function enqueue(queue: PrefetchQueue, id: string, urgent: boolean, limit: number) {
  if (urgent) queue.pending.unshift(id)
  else queue.pending.push(id)
  queue.queued.add(id)
  const overflow = queue.pending.splice(limit)
  overflow.forEach((dropped) => queue.queued.delete(dropped))
}

export function dequeue(queue: PrefetchQueue, concurrency: number): string | undefined {
  if (queue.running >= concurrency) return undefined
  const next = queue.pending.shift()
  if (!next) return undefined
  queue.queued.delete(next)
  queue.inflight.add(next)
  queue.running += 1
  return next
}

export function settle(queue: PrefetchQueue, id: string) {
  queue.running -= 1
  queue.inflight.delete(id)
}

export function clearPending(queue: PrefetchQueue) {
  queue.pending.length = 0
  queue.queued.clear()
}

export function touchRecent(recent: Map<string, true>, id: string, capacity: number) {
  recent.delete(id)
  recent.set(id, true)
  const excess = [...recent.keys()].slice(0, Math.max(0, recent.size - capacity))
  excess.forEach((key) => recent.delete(key))
}

export function admits(recent: ReadonlyMap<string, true>, id: string, capacity: number, urgent: boolean) {
  return urgent || recent.has(id) || recent.size < capacity
}
