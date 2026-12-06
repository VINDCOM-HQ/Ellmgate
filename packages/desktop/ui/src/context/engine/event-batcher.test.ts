import { describe, expect, test } from "bun:test"
import type { EventFrame } from "@ellmgate-ai/sdk"
import { coalesceKey, createEventBatcher, type RoutedEvent } from "./event-batcher"

const activity = (sessionId: string, status: "busy" | "idle"): EventFrame => ({
  event: "session.activity.changed",
  workspace: "/d",
  data: { activity: { sessionId, status } },
})
const block = (messageId: string, id: string, text: string): EventFrame => ({
  event: "message.block.changed",
  workspace: "/d",
  data: { block: { id, messageId, sessionId: "sn", order: 0, type: "text", text } },
})
const other = (): EventFrame => ({
  event: "session.plan.changed",
  workspace: "/d",
  data: { sessionId: "s", items: [] },
})

describe("coalesceKey", () => {
  test("keys activity and block updates and ignores the rest", () => {
    expect(coalesceKey("/d", activity("s", "busy"))).toBe("session.activity.changed:/d:s")
    expect(coalesceKey("/d", block("m", "b", "x"))).toBe("message.block.changed:/d:m:b")
    expect(coalesceKey("/d", other())).toBeUndefined()
  })
})

describe("createEventBatcher", () => {
  test("keeps only the latest coalesced event, in arrival order of the survivor", () => {
    const delivered: RoutedEvent[][] = []
    const batcher = createEventBatcher({ deliver: (events) => delivered.push([...events]) })
    batcher.push({ directory: "/d", frame: activity("s", "busy") })
    batcher.push({ directory: "/d", frame: other() })
    batcher.push({ directory: "/d", frame: activity("s", "idle") })
    expect(batcher.size()).toBe(2)
    batcher.flush()
    expect(delivered).toHaveLength(1)
    expect(delivered[0]?.map((event) => event.frame.event)).toEqual([
      "session.plan.changed",
      "session.activity.changed",
    ])
    const last = delivered[0]?.[1]?.frame
    expect(last?.event === "session.activity.changed" ? last.data.activity.status : undefined).toBe("idle")
  })

  test("does not coalesce across directories and skips empty flushes", () => {
    const delivered: RoutedEvent[][] = []
    const batcher = createEventBatcher({ deliver: (events) => delivered.push([...events]) })
    batcher.flush()
    batcher.push({ directory: "/a", frame: activity("s", "busy") })
    batcher.push({ directory: "/b", frame: activity("s", "busy") })
    batcher.flush()
    expect(delivered).toHaveLength(1)
    expect(delivered[0]).toHaveLength(2)
  })

  test("flushes on its own after a frame", async () => {
    const delivered: RoutedEvent[][] = []
    const batcher = createEventBatcher({ deliver: (events) => delivered.push([...events]), frameMs: 1 })
    batcher.push({ directory: "/a", frame: other() })
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(delivered).toHaveLength(1)
  })
})
