import { describe, expect, test } from "bun:test"
import { admits, clearPending, dequeue, emptyQueue, enqueue, mergeByOrder, settle, touchRecent } from "./prefetch-queue"

describe("mergeByOrder", () => {
  test("lets incoming items replace existing ones and sorts by order, not id", () => {
    const merged = mergeByOrder(
      [
        { id: "b", order: 1, v: 1 },
        { id: "z", order: 0, v: 1 },
      ],
      [
        { id: "a", order: 2, v: 2 },
        { id: "b", order: 1, v: 2 },
      ],
    )
    expect(merged).toEqual([
      { id: "z", order: 0, v: 1 },
      { id: "b", order: 1, v: 2 },
      { id: "a", order: 2, v: 2 },
    ])
  })

  test("skips entries without ids", () => {
    expect(mergeByOrder([undefined, { id: "", order: 0 }], [{ id: "x", order: 0 }])).toEqual([{ id: "x", order: 0 }])
  })
})

describe("prefetch queue", () => {
  test("puts urgent work first and trims overflow from the back", () => {
    const queue = emptyQueue()
    enqueue(queue, "a", false, 2)
    enqueue(queue, "b", false, 2)
    enqueue(queue, "c", true, 2)
    expect(queue.pending).toEqual(["c", "a"])
    expect([...queue.queued]).toEqual(["a", "c"])
  })

  test("respects the concurrency limit until work settles", () => {
    const queue = emptyQueue()
    enqueue(queue, "a", false, 5)
    enqueue(queue, "b", false, 5)
    expect(dequeue(queue, 1)).toBe("a")
    expect(dequeue(queue, 1)).toBeUndefined()
    settle(queue, "a")
    expect(queue.inflight.size).toBe(0)
    expect(dequeue(queue, 1)).toBe("b")
  })

  test("clears pending work without touching in-flight work", () => {
    const queue = emptyQueue()
    enqueue(queue, "a", false, 5)
    enqueue(queue, "b", false, 5)
    dequeue(queue, 1)
    clearPending(queue)
    expect(queue.pending).toEqual([])
    expect(queue.queued.size).toBe(0)
    expect(queue.inflight.has("a")).toBe(true)
  })
})

describe("recent sessions", () => {
  test("keeps the most recently touched ids within capacity", () => {
    const recent = new Map<string, true>()
    ;["a", "b", "c"].forEach((id) => touchRecent(recent, id, 2))
    expect([...recent.keys()]).toEqual(["b", "c"])
    touchRecent(recent, "b", 2)
    expect([...recent.keys()]).toEqual(["c", "b"])
  })

  test("admits urgent, known or capacity-fitting sessions", () => {
    const full = new Map<string, true>([
      ["a", true],
      ["b", true],
    ])
    expect(admits(full, "z", 2, false)).toBe(false)
    expect(admits(full, "z", 2, true)).toBe(true)
    expect(admits(full, "a", 2, false)).toBe(true)
    expect(admits(new Map(), "z", 2, false)).toBe(true)
  })
})
