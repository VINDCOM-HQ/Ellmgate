import type { AsyncStorage, SyncStorage } from "@solid-primitives/storage"

export type AnyStorage = SyncStorage | AsyncStorage

type HydrateInput<S> = {
  current: S
  key: string
  revise: (raw: string) => string
}

export function hydrateSync(input: HydrateInput<SyncStorage>): string | null {
  const { current, key, revise } = input
  const present = current.getItem(key)
  if (present === null) return null
  const revised = revise(present)
  if (revised !== present) current.setItem(key, revised)
  return revised
}

export async function hydrateAsync(input: HydrateInput<AnyStorage | undefined>): Promise<string | null> {
  const { current, key, revise } = input
  if (!current) return null
  const present = await current.getItem(key)
  if (present === null) return null
  const revised = revise(present)
  if (revised !== present) await current.setItem(key, revised)
  return revised
}
