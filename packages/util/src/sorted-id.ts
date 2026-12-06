export type IdSeek = { readonly found: boolean; readonly index: number }

export function seekById<T extends { readonly id: string }>(sorted: readonly T[], id: string): IdSeek {
  let start = 0
  let end = sorted.length
  while (start < end) {
    const probe = start + Math.floor((end - start) / 2)
    if (sorted[probe].id < id) start = probe + 1
    else end = probe
  }
  return { found: sorted[start]?.id === id, index: start }
}
