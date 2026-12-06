import { describe, expect, test } from "bun:test"
import { frontAskFor } from "./call-asks"

describe("frontAskFor", () => {
  const ask = (id: string, callId?: string) => ({ id, toolCall: callId ? { callId } : undefined })

  test("returns the first queued ask when it targets the call", () => {
    expect(frontAskFor([ask("a", "call-1"), ask("b", "call-2")], "call-1")?.id).toBe("a")
  })

  test("ignores asks for the call that are not at the front of the queue", () => {
    expect(frontAskFor([ask("a", "call-2"), ask("b", "call-1")], "call-1")).toBeUndefined()
  })

  test("ignores asks without a tool reference and empty queues", () => {
    expect(frontAskFor([ask("a")], "call-1")).toBeUndefined()
    expect(frontAskFor(undefined, "call-1")).toBeUndefined()
    expect(frontAskFor([], "call-1")).toBeUndefined()
  })
})
