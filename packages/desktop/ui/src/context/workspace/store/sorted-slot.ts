export type Compare<T> = (left: T, right: T) => number
export type IdSeek = { readonly found: boolean; readonly index: number }

export type SortedSlot<T extends { id: string }> = {
  read: () => T[] | undefined
  seed: (item: T) => void
  replace: (index: number, item: T) => void
  edit: (change: (draft: T[]) => void) => void
  compare: Compare<T>
}

export function insertionIndex<T>(list: readonly T[], item: T, compare: Compare<T>): number {
  let start = 0
  let end = list.length
  while (start < end) {
    const probe = start + Math.floor((end - start) / 2)
    const current = list[probe]
    if (current !== undefined && compare(current, item) < 0) start = probe + 1
    else end = probe
  }
  return start
}

export function locateById<T extends { id: string }>(list: readonly T[], id: string): IdSeek {
  const index = list.findIndex((item) => item.id === id)
  return index >= 0 ? { found: true, index } : { found: false, index: list.length }
}

export function upsertSorted<T extends { id: string }>(slot: SortedSlot<T>, item: T) {
  const list = slot.read()
  if (!list) {
    slot.seed(item)
    return
  }
  const hit = locateById(list, item.id)
  const current = list[hit.index]
  if (hit.found && current !== undefined && slot.compare(current, item) === 0) {
    slot.replace(hit.index, item)
    return
  }
  slot.edit((draft) => {
    const stale = draft.findIndex((row) => row.id === item.id)
    if (stale >= 0) draft.splice(stale, 1)
    draft.splice(insertionIndex(draft, item, slot.compare), 0, item)
  })
}

export function removeSorted<T extends { id: string }>(slot: SortedSlot<T>, id: string) {
  const list = slot.read()
  if (!list || !locateById(list, id).found) return false
  slot.edit((draft) => {
    const hit = locateById(draft, id)
    if (hit.found) draft.splice(hit.index, 1)
  })
  return true
}

export function insertSortedCopy<T>(list: readonly T[], item: T, compare: Compare<T>) {
  const index = insertionIndex(list, item, compare)
  return [...list.slice(0, index), item, ...list.slice(index)]
}
