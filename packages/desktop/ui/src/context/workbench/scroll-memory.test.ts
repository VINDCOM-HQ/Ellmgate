import { describe, expect, test } from "bun:test"
import { copyPositions, createScrollMemory, type ScrollMark } from "./scroll-memory"

type Positions = Record<string, ScrollMark>

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

function harness(initial: Record<string, Positions> = {}) {
  const saved: Record<string, Positions> = { ...initial }
  const flushes: Array<{ key: string; value: Positions }> = []
  const persistence = createScrollMemory({
    debounceMs: 10,
    getSnapshot: (key) => saved[key],
    onFlush: (key, value) => {
      saved[key] = value
      flushes.push({ key, value })
    },
  })
  return { saved, flushes, persistence }
}

describe("createScrollPersistence", () => {
  test("coalesces a burst of scroll updates into one write", async () => {
    const { flushes, persistence } = harness({ s: { review: { x: 0, y: 0 } } })
    Array.from({ length: 25 }, (_, step) => step + 1).forEach((y) => persistence.setScroll("s", "review", { x: 0, y }))
    await wait(40)
    expect(flushes).toHaveLength(1)
    expect(flushes[0]?.value.review).toEqual({ x: 0, y: 25 })
    persistence.dispose()
  })

  test("ignores a position that did not change", async () => {
    const { flushes, persistence } = harness({ s: { review: { x: 3, y: 4 } } })
    persistence.setScroll("s", "review", { x: 3, y: 4 })
    await wait(25)
    expect(flushes).toHaveLength(0)
    persistence.dispose()
  })

  test("reads seeded snapshot positions before any write", () => {
    const { persistence } = harness({ s: { file: { x: 1, y: 9 } } })
    expect(persistence.scroll("s", "file")).toEqual({ x: 1, y: 9 })
    expect(persistence.scroll("s", "missing")).toBeUndefined()
  })

  test("flushAll writes pending keys immediately and drop cancels them", async () => {
    const { flushes, persistence } = harness()
    persistence.setScroll("a", "t", { x: 0, y: 1 })
    persistence.setScroll("b", "t", { x: 0, y: 2 })
    persistence.drop(["b"])
    persistence.flushAll()
    expect(flushes.map((entry) => entry.key)).toEqual(["a"])
    await wait(25)
    expect(flushes).toHaveLength(1)
    persistence.dispose()
  })
})

describe("copyPositions", () => {
  test("clones positions and skips empty entries", () => {
    const source = { a: { x: 1, y: 2 }, b: undefined } as unknown as Positions
    const copy = copyPositions(source)
    expect(copy).toEqual({ a: { x: 1, y: 2 } })
    expect(copy.a).not.toBe(source.a)
    expect(copyPositions()).toEqual({})
  })
})
