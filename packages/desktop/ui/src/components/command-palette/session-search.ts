import type { SessionSearchPage, SessionSearchRequest } from "@ellmgate-ai/sdk"
import { uniqueBy, type SessionHit } from "./entries"

const BATCH_LIMIT = 4
const MAX_QUERY_LENGTH = 256
const SEARCH_DELAY_MS = 180

type SearchState = {
  root: string
  query: string
  controller: AbortController
  pages: { archived: boolean; cursor?: string | null; hits: SessionHit[] }[]
  pending?: Promise<ChatResults>
}

type ChatResults = { hits: SessionHit[]; hasMore: boolean }

export function createSessionSearch(deps: {
  root: () => string
  describe: (directory: string) => string
  directoryFor: (path: string) => string | undefined
  untitled: () => string
  fetch: (root: string, request: SessionSearchRequest, signal: AbortSignal) => Promise<SessionSearchPage | undefined>
}) {
  const empty: ChatResults = { hits: [], hasMore: false }
  let current: SearchState | undefined

  const cancel = () => {
    current?.controller.abort()
    current = undefined
  }

  const combined = (state: SearchState): ChatResults => ({
    hits: uniqueBy(
      state.pages.flatMap((page) => page.hits),
      (hit) => hit.id,
    ),
    hasMore: state.pages.some((page) => page.cursor !== null),
  })

  const fetchMore = async (state: SearchState, page: SearchState["pages"][number]) => {
    const signal = state.controller.signal
    const seen = new Set(page.cursor ? [page.cursor] : [])
    for (let batch = 0; batch < BATCH_LIMIT && page.cursor !== null && !signal.aborted; batch++) {
      const result = await deps.fetch(
        state.root,
        { query: state.query, archived: page.archived, cursor: page.cursor },
        signal,
      )
      if (!result || signal.aborted) break

      page.cursor = result.nextCursor
      if (page.cursor !== null) {
        if (seen.has(page.cursor)) page.cursor = null
        else seen.add(page.cursor)
      }

      const hits = result.data.flatMap(({ session, textMatch }): SessionHit[] => {
        const directory = deps.directoryFor(session.workspacePath)
        if (!directory || session.parentId || Boolean(session.archivedAt) !== page.archived) return []
        return [
          {
            id: session.id,
            title: session.title || deps.untitled(),
            directory,
            description: deps.describe(directory),
            archived: session.archivedAt,
            updated: session.updatedAt,
            textMatch,
          },
        ]
      })
      page.hits.push(...hits)
      if (hits.length) return
    }
  }

  const load = (state: SearchState, delay: number) => {
    if (state.pending) return state.pending
    state.pending = (async () => {
      if (delay) await new Promise<void>((resolve) => setTimeout(resolve, delay))
      const signal = state.controller.signal
      if (signal.aborted) return empty
      await Promise.all(state.pages.map((page) => fetchMore(state, page).catch(() => undefined)))
      return signal.aborted ? empty : combined(state)
    })().finally(() => {
      state.pending = undefined
    })
    return state.pending
  }

  const search = (input: string): ChatResults | Promise<ChatResults> => {
    const query = input.trim()
    const root = deps.root()
    if (!root || !query || [...query].length > MAX_QUERY_LENGTH) {
      cancel()
      return empty
    }
    if (current?.query === query && current.root === root) return current.pending ?? combined(current)
    cancel()
    current = {
      query,
      root,
      controller: new AbortController(),
      pages: [
        { archived: false, hits: [] },
        { archived: true, hits: [] },
      ],
    }
    return load(current, SEARCH_DELAY_MS)
  }

  return { search, cancel, more: () => (current ? load(current, 0) : Promise.resolve(empty)) }
}
