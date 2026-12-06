import type { DisposeCheck, EvictPlan } from "./types"

export function pickDirectoriesToEvict(input: EvictPlan) {
  const lastSeen = (directory: string) => input.state.get(directory)?.lastAccessAt ?? 0
  const candidates = input.stores.filter((directory) => !input.pins.has(directory))
  const oldestFirst = [...candidates].sort((a, b) => lastSeen(a) - lastSeen(b))
  const picked = oldestFirst.reduce(
    (acc, directory) => {
      const idle = input.now - lastSeen(directory) >= input.ttl
      if (!idle && acc.overflow <= 0) return acc
      return { overflow: acc.overflow - 1, list: [...acc.list, directory] }
    },
    { overflow: input.stores.length - input.max, list: [] as string[] },
  )
  return picked.list
}

export function canDisposeDirectory(input: DisposeCheck) {
  const busy = input.pinned || input.booting || input.loadingSessions
  return !!input.directory && input.hasStore && !busy
}
