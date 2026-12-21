import { describe, expect, test } from "bun:test"
import type { AgentSession } from "@ellmgate-ai/sdk"
import { pinnedFirst, withPinnedChats } from "./sidebar-pins"

const chat = (id: string, title = id): AgentSession => ({ id, title }) as AgentSession

describe("sidebar pin ordering", () => {
  test("places pinned rows first without changing their existing order or that of the other rows", () => {
    const rows = ["one", "two", "three", "four"]
    const pinned = new Set(["two", "four"])
    expect(pinnedFirst(rows, (row) => pinned.has(row))).toEqual(["two", "four", "one", "three"])
    expect(rows).toEqual(["one", "two", "three", "four"])
  })

  test("shows pinned chats outside the recent page and deduplicates those already listed", () => {
    const recent = [chat("new"), chat("pinned", "Stale title")]
    const pinned = [chat("old"), chat("pinned", "Renamed title")]
    expect(withPinnedChats(recent, pinned)).toEqual([pinned[0], pinned[1], recent[0]])
  })
})
