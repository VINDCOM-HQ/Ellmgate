import { batch } from "solid-js"
import { createStore, reconcile, type SetStoreFunction } from "solid-js/store"
import type { MessageList, SessionMessage } from "@ellmgate-ai/sdk"
import { withBackoff } from "@ellmgate-ai/util/backoff"
import type { State } from "../workspace/store/types"
import { byOrder } from "../workspace/store/utils"
import { withoutBlocks } from "../workspace/store/event-reducer"
import { sortedBlocks } from "./optimistic"

export const PAGE_LIMIT = 500
export const MAX_HELD_MESSAGES = 20_000

type Fetcher = (query: { sessionId: string; limit: number; cursor?: string }) => Promise<{ data?: MessageList }>

export type LoadRequest = {
  key: string
  sessionId: string
  fetch: Fetcher
  setStore: SetStoreFunction<State>
  held: () => readonly SessionMessage[]
  onPrepend?: (added: readonly SessionMessage[]) => void
}

export type TranscriptPage = {
  messages: SessionMessage[]
  older: string | null
}

type HistoryFlags = {
  loaded: Record<string, boolean>
  loading: Record<string, boolean>
  loadingOlder: Record<string, boolean>
  older: Record<string, string | null>
  capped: Record<string, boolean>
}

const complete = (entries: readonly (SessionMessage | null | undefined)[]) =>
  entries.filter((entry): entry is SessionMessage => !!entry?.id)

export async function fetchTranscriptPage(sessionId: string, fetch: Fetcher, cursor?: string): Promise<TranscriptPage> {
  const response = await withBackoff(() => fetch({ sessionId, limit: PAGE_LIMIT, cursor }))
  return { messages: complete(response.data?.data ?? []), older: response.data?.nextCursor ?? null }
}

function mergeMessages(earlier: readonly SessionMessage[], later: readonly SessionMessage[]): SessionMessage[] {
  const merged = new Map<string, SessionMessage>([...earlier, ...later].map((entry) => [entry.id, entry]))
  return [...merged.values()].sort(byOrder)
}

export type MessageHistoryOptions = {
  readonly maxHeld?: number
}

export function createMessageHistory(options: MessageHistoryOptions = {}) {
  const maxHeld = options.maxHeld ?? MAX_HELD_MESSAGES
  const [meta, setMeta] = createStore<HistoryFlags>({
    loaded: {},
    loading: {},
    loadingOlder: {},
    older: {},
    capped: {},
  })

  function writeBlocks(request: LoadRequest, entries: readonly SessionMessage[]) {
    entries.forEach((entry) =>
      request.setStore("block", entry.id, reconcile(sortedBlocks(entry.blocks ?? []), { key: "id" })),
    )
  }

  function commitNewest(request: LoadRequest, page: TranscriptPage) {
    const newest = page.messages.map(withoutBlocks).sort(byOrder)
    const first = newest[0]?.order
    const held = meta.loaded[request.key] ? [] : request.held().filter(
      (entry) => page.older === null || first === undefined || entry.order >= first,
    )
    const messages = mergeMessages(held, newest)
    batch(() => {
      request.setStore("message", request.sessionId, reconcile(messages, { key: "id" }))
      writeBlocks(request, page.messages)
      setMeta("older", request.key, page.older)
      setMeta("capped", request.key, false)
      setMeta("loaded", request.key, true)
    })
  }

  function commitOlder(request: LoadRequest, page: TranscriptPage) {
    const held = request.held()
    const heldIds = new Set(held.map((entry) => entry.id))
    const added = page.messages.map(withoutBlocks).filter((entry) => !heldIds.has(entry.id))
    const messages = mergeMessages(added, held)
    const capped = page.older !== null && messages.length >= maxHeld
    batch(() => {
      request.onPrepend?.(added)
      request.setStore("message", request.sessionId, reconcile(messages, { key: "id" }))
      writeBlocks(request, page.messages)
      setMeta("older", request.key, capped ? null : page.older)
      setMeta("capped", request.key, capped)
    })
  }

  async function load(request: LoadRequest) {
    if (meta.loading[request.key]) return
    setMeta("loading", request.key, true)
    try {
      commitNewest(request, await fetchTranscriptPage(request.sessionId, request.fetch))
    } finally {
      setMeta("loading", request.key, false)
    }
  }

  async function loadOlder(request: LoadRequest) {
    const cursor = meta.older[request.key]
    if (!cursor || meta.loadingOlder[request.key]) return
    setMeta("loadingOlder", request.key, true)
    try {
      commitOlder(request, await fetchTranscriptPage(request.sessionId, request.fetch, cursor))
    } finally {
      setMeta("loadingOlder", request.key, false)
    }
  }

  return {
    load,
    loadOlder,
    loaded: (key: string) => meta.loaded[key] === true,
    loading: (key: string) => meta.loading[key] ?? false,
    loadingOlder: (key: string) => meta.loadingOlder[key] ?? false,
    hasOlder: (key: string) => !!meta.older[key],
    capped: (key: string) => meta.capped[key] === true,
  }
}
