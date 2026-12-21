import { describe, expect, test } from "bun:test"
import { createRoot } from "solid-js"
import { createStore } from "solid-js/store"
import type { MessageBlock, MessageList, SessionMessage } from "@ellmgate-ai/sdk"
import { createDirectoryState } from "../workspace/store/directory-state"
import { withoutBlocks } from "../workspace/store/event-reducer"
import type { State } from "../workspace/store/types"
import { MAX_HELD_MESSAGES, PAGE_LIMIT, createMessageHistory, fetchTranscriptPage } from "./message-history"

const SESSION = "sn_1"
const KEY = "/repo\nsn_1"

const message = (order: number): SessionMessage & { blocks: MessageBlock[] } => ({
  id: `mg_${String(order).padStart(6, "0")}`,
  sessionId: SESSION,
  role: "user",
  order,
  createdAt: new Date(Date.UTC(2026, 10, 17, 0, 0, order)).toISOString(),
  agent: "build",
  model: { providerId: "openai", modelId: "gpt" },
  blocks: [
    {
      id: `bk_${order}`,
      sessionId: SESSION,
      messageId: `mg_${String(order).padStart(6, "0")}`,
      order: 0,
      type: "text",
      text: `m${order}`,
    } as MessageBlock,
  ],
})

type Query = { sessionId: string; limit: number; cursor?: string }

function engine(total: number) {
  const transcript = Array.from({ length: total }, (_, index) => message(index + 1))
  const queries: Query[] = []
  const fetch = async (query: Query): Promise<{ data?: MessageList }> => {
    queries.push(query)
    const end = query.cursor ? Number(query.cursor) : transcript.length
    const start = Math.max(0, end - query.limit)
    return { data: { data: transcript.slice(start, end), nextCursor: start > 0 ? String(start) : null } }
  }
  return { fetch, queries }
}

function harness(total: number, maxHeld?: number) {
  const [store, setStore] = createStore<State>(
    createDirectoryState({ localMeta: undefined, iconOverride: undefined, repo: undefined }),
  )
  const { fetch, queries } = engine(total)
  const history = createRoot(() => createMessageHistory(maxHeld === undefined ? {} : { maxHeld }))
  const request = { key: KEY, sessionId: SESSION, fetch, setStore, held: () => store.message[SESSION] ?? [] }
  const orders = () => (store.message[SESSION] ?? []).map((entry) => entry.order)
  return { store, history, request, queries, orders }
}

describe("fetchTranscriptPage", () => {
  test("asks for the newest page first and returns the older cursor", async () => {
    const { fetch, queries } = engine(PAGE_LIMIT + 3)
    const page = await fetchTranscriptPage(SESSION, fetch)
    expect(queries).toEqual([{ sessionId: SESSION, limit: PAGE_LIMIT, cursor: undefined }])
    expect(page.messages[0]?.order).toBe(4)
    expect(page.messages.at(-1)?.order).toBe(PAGE_LIMIT + 3)
    expect(page.older).toBe("3")
  })
})

describe("createMessageHistory", () => {
  test("opens a session with only the newest page", async () => {
    const h = harness(PAGE_LIMIT * 3)
    await h.history.load(h.request)
    expect(h.queries).toHaveLength(1)
    expect(h.orders()).toHaveLength(PAGE_LIMIT)
    expect(h.orders()[0]).toBe(PAGE_LIMIT * 2 + 1)
    expect(h.history.loaded(KEY)).toBe(true)
    expect(h.history.hasOlder(KEY)).toBe(true)
    expect(h.store.block[message(PAGE_LIMIT * 3).id]?.[0]?.id).toBe(`bk_${PAGE_LIMIT * 3}`)
  })

  test("an empty initial response keeps the first optimistic message and its text", async () => {
    const h = harness(0)
    const optimistic = message(1)
    h.request.setStore("message", SESSION, [withoutBlocks(optimistic)])
    h.request.setStore("block", optimistic.id, optimistic.blocks)
    await h.history.load(h.request)
    expect(h.history.loaded(KEY)).toBe(true)
    expect(h.store.message[SESSION]).toEqual([withoutBlocks(optimistic)])
    expect(h.store.block[optimistic.id]).toEqual(optimistic.blocks)
  })

  test("keeps live rows in the newest page window while using server rows for matching ids", async () => {
    const h = harness(PAGE_LIMIT + 1)
    const alreadyPaged = message(1)
    const duplicate = { ...message(PAGE_LIMIT + 1), order: PAGE_LIMIT }
    const arrived = message(PAGE_LIMIT + 2)
    h.request.setStore("message", SESSION, [alreadyPaged, duplicate, arrived])
    await h.history.load(h.request)
    expect(h.orders()).toEqual(Array.from({ length: PAGE_LIMIT + 1 }, (_, index) => index + 2))
  })

  test("prepends older pages in order until the oldest page", async () => {
    const h = harness(PAGE_LIMIT + 2)
    await h.history.load(h.request)
    expect(h.history.hasOlder(KEY)).toBe(true)
    await h.history.loadOlder(h.request)
    expect(h.queries.at(-1)?.cursor).toBe("2")
    expect(h.orders()).toEqual(Array.from({ length: PAGE_LIMIT + 2 }, (_, index) => index + 1))
    expect(h.history.hasOlder(KEY)).toBe(false)
    await h.history.loadOlder(h.request)
    expect(h.queries).toHaveLength(2)
    expect(h.history.capped(KEY)).toBe(false)
  })

  test("reports only the newly prepended messages inside the same update", async () => {
    const h = harness(PAGE_LIMIT + 2)
    await h.history.load(h.request)
    const seen: { added: number[]; heldAtCall: number }[] = []
    await h.history.loadOlder({
      ...h.request,
      onPrepend: (added) => seen.push({ added: added.map((entry) => entry.order), heldAtCall: h.orders().length }),
    })
    expect(seen).toEqual([{ added: [1, 2], heldAtCall: PAGE_LIMIT }])
  })

  test("keeps messages that arrived live while an older page loads", async () => {
    const h = harness(PAGE_LIMIT + 1)
    await h.history.load(h.request)
    const live = message(PAGE_LIMIT + 2)
    h.request.setStore("message", SESSION, (current) => [...(current ?? []), live])
    await h.history.loadOlder(h.request)
    expect(h.orders().at(0)).toBe(1)
    expect(h.orders().at(-1)).toBe(PAGE_LIMIT + 2)
  })

  test("stops at the cap and reports it instead of truncating silently", async () => {
    const cap = 4 * PAGE_LIMIT
    const h = harness(cap + PAGE_LIMIT, cap)
    await h.history.load(h.request)
    for (let page = 1; page < cap / PAGE_LIMIT; page++) {
      expect(h.history.capped(KEY)).toBe(false)
      await h.history.loadOlder(h.request)
    }
    expect(h.orders()).toHaveLength(cap)
    expect(h.history.capped(KEY)).toBe(true)
    expect(h.history.hasOlder(KEY)).toBe(false)
    const asked = h.queries.length
    await h.history.loadOlder(h.request)
    expect(h.queries).toHaveLength(asked)
  })

  test.each([
    { total: MAX_HELD_MESSAGES - 1, capped: false },
    { total: MAX_HELD_MESSAGES, capped: true },
  ])("holds $total messages at the default boundary with capped=$capped", async ({ total, capped }) => {
    const h = harness(3 * PAGE_LIMIT)
    await h.history.load(h.request)
    const held = withoutBlocks(message(1))
    const newer = Array.from({ length: total - PAGE_LIMIT }, (_, index) => {
      const order = 3 * PAGE_LIMIT + index + 1
      return { ...held, id: `mg_${order}`, order }
    })
    h.request.setStore("message", SESSION, newer)
    await h.history.loadOlder(h.request)
    expect(h.request.held()).toHaveLength(total)
    expect(h.history.capped(KEY)).toBe(capped)
    expect(h.history.hasOlder(KEY)).toBe(!capped)
  })

  test("a reload resets the older cursor and the cap", async () => {
    const h = harness(PAGE_LIMIT + 1)
    await h.history.load(h.request)
    await h.history.loadOlder(h.request)
    expect(h.history.hasOlder(KEY)).toBe(false)
    await h.history.load(h.request)
    expect(h.history.hasOlder(KEY)).toBe(true)
  })
})
