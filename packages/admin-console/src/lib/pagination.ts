export type PaginationState = {
  limit: number
  offset: number
  returned: number
  total?: number | null
}

export type PaginationView = {
  hasPrev: boolean
  hasNext: boolean
  prevOffset: number
  nextOffset: number
  rangeLabel: string
  totalKnown: boolean
}

export function buildPaginationView(state: PaginationState): PaginationView {
  const limit = Math.max(1, state.limit)
  const offset = Math.max(0, state.offset)
  const returned = Math.max(0, state.returned)
  const total = typeof state.total === "number" && Number.isFinite(state.total) ? Math.max(0, state.total) : null
  const totalKnown = total !== null

  const hasPrev = offset > 0
  const hasNext = totalKnown ? offset + returned < total : returned === limit

  const first = returned === 0 ? 0 : offset + 1
  const last = offset + returned
  const rangeLabel =
    returned === 0
      ? totalKnown && total === 0
        ? "No results"
        : "No results on this page"
      : totalKnown
        ? `${first}–${last} of ${total}`
        : `${first}–${last}`

  return {
    hasPrev,
    hasNext,
    prevOffset: Math.max(0, offset - limit),
    nextOffset: offset + limit,
    rangeLabel,
    totalKnown,
  }
}

export function paginationHref(pathname: string, search: string, offset: number, limit: number): string {
  const params = new URLSearchParams(search)
  params.set("limit", String(limit))
  if (offset > 0) {
    params.set("offset", String(offset))
  } else {
    params.delete("offset")
  }
  const query = params.toString()
  return query ? `${pathname}?${query}` : pathname
}
