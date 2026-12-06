import { batch, untrack } from "solid-js"
import { reconcile } from "solid-js/store"
import type { AgentSession } from "@ellmgate-ai/sdk"
import { createScopedCache } from "@/utils/scoped-cache"
import type { useEngineClient } from "@/context/engine/engine-client"
import { fetchTranscriptPage } from "@/context/conversation/message-history"
import { withoutBlocks } from "@/context/workspace/store/event-reducer"
import type { useWorkspaceStore } from "@/context/workspace/workspace-store"
import {
  admits,
  clearPending,
  dequeue,
  emptyQueue,
  enqueue,
  mergeByOrder,
  settle,
  touchRecent,
  type PrefetchQueue,
} from "./prefetch-queue"

const CONCURRENCY = 1
const PENDING_LIMIT = 6
const DIRECTORY_LIMIT = 30
const DIRECTORY_TTL_MS = 30 * 60_000
const RECENT_PER_DIRECTORY = 10

export function createPrefetchController(deps: {
  engineClient: ReturnType<typeof useEngineClient>
  workspaceStore: ReturnType<typeof useWorkspaceStore>
}) {
  const { workspaceStore } = deps
  const generation = { current: 0 }
  const cacheOptions = { maxEntries: DIRECTORY_LIMIT, ttlMs: DIRECTORY_TTL_MS }
  const queues = createScopedCache<PrefetchQueue>(emptyQueue, cacheOptions)
  const recents = createScopedCache<Map<string, true>>(() => new Map(), cacheOptions)

  const invalidate = () => {
    generation.current += 1
    for (const queue of queues.values()) clearPending(queue)
  }

  const fetchHistory = async (directory: string, sessionId: string, ticket: number) => {
    const [store, setStore] = workspaceStore.child(directory, { bootstrap: false })
    const client = workspaceStore.client(directory)
    const { messages: entries } = await fetchTranscriptPage(sessionId, (query) => client.listMessages(query))
    if (generation.current !== ticket) return
    const messages = mergeByOrder(store.message[sessionId] ?? [], entries.map(withoutBlocks))
    batch(() => {
      setStore("message", sessionId, reconcile(messages, { key: "id" }))
      entries.forEach((entry) => {
        const blocks = mergeByOrder(store.block[entry.id] ?? [], entry.blocks ?? [])
        setStore("block", entry.id, reconcile(blocks, { key: "id" }))
      })
    })
  }

  const drain = (directory: string) => {
    const queue = queues.get(directory)
    const sessionId = dequeue(queue, CONCURRENCY)
    if (!sessionId) return
    void fetchHistory(directory, sessionId, generation.current)
      .catch(() => undefined)
      .finally(() => {
        settle(queue, sessionId)
        drain(directory)
      })
  }

  const prefetchSession = (session: AgentSession, priority: "high" | "low" = "low") => {
    const directory = session.workspacePath
    if (!directory) return
    const [store] = workspaceStore.child(directory, { bootstrap: false })
    if (untrack(() => store.message[session.id] !== undefined)) return

    const queue = queues.get(directory)
    if (queue.inflight.has(session.id) || queue.queued.has(session.id)) return

    const urgent = priority === "high"
    const recent = recents.get(directory)
    if (!admits(recent, session.id, RECENT_PER_DIRECTORY, urgent)) return
    touchRecent(recent, session.id, RECENT_PER_DIRECTORY)

    enqueue(queue, session.id, urgent, PENDING_LIMIT)
    drain(directory)
  }

  return { prefetchSession, invalidate }
}
