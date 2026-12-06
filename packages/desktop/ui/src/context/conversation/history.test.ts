import { describe, expect, test } from "bun:test"
import { createInflight, historyKey, joinDirectoryPath } from "./history"

describe("history helpers", () => {
  test("historyKey separates directory and session", () => {
    expect(historyKey("/a", "s")).toBe("/a\ns")
  })

  test("joinDirectoryPath collapses the first double slash", () => {
    expect(joinDirectoryPath("/repo", "src/a.ts")).toBe("/repo/src/a.ts")
    expect(joinDirectoryPath("/", "a")).toBe("/a")
  })

  test("createInflight shares a running task per key", async () => {
    const share = createInflight()
    const calls = { count: 0 }
    const start = () => {
      calls.count += 1
      return Promise.resolve()
    }
    const first = share("k", start)
    expect(share("k", start)).toBe(first)
    await first
    await share("k", start)
    expect(calls.count).toBe(2)
  })
})
