import { afterEach, beforeEach, describe, expect, it } from "bun:test"

import {
  clearStoredSubagentRuns,
  readStoredSubagentRuns,
  subagentRunsStorageKey,
  writeStoredSubagentRuns,
} from "./subagent-runs-storage"
import type { SubagentRun } from "./subagent-runs"

const scope = "user@example.com"
const sessionId = "sess_1"

const doneRun: SubagentRun = {
  id: "call_1",
  subagentType: "explore",
  description: "Scan repo",
  prompt: "Find auth files",
  status: "done",
  response: "Found 3 files",
}

const store = new Map<string, string>()

beforeEach(() => {
  store.clear()
  globalThis.sessionStorage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, value)
    },
    removeItem: (key: string) => {
      store.delete(key)
    },
    clear: () => store.clear(),
    key: () => null,
    get length() {
      return store.size
    },
  }
})

afterEach(() => {
  clearStoredSubagentRuns(scope, sessionId)
})

describe("subagent-runs-storage", () => {
  it("round-trips runs for a session", () => {
    writeStoredSubagentRuns(scope, sessionId, [doneRun])
    expect(readStoredSubagentRuns(scope, sessionId)).toEqual([doneRun])
  })

  it("clears storage when writing an empty list", () => {
    writeStoredSubagentRuns(scope, sessionId, [doneRun])
    writeStoredSubagentRuns(scope, sessionId, [])
    expect(readStoredSubagentRuns(scope, sessionId)).toEqual([])
  })

  it("marks interrupted running runs as done on restore", () => {
    const running: SubagentRun = { ...doneRun, id: "call_2", status: "running", response: "partial" }
    writeStoredSubagentRuns(scope, sessionId, [running])
    expect(readStoredSubagentRuns(scope, sessionId)).toEqual([{ ...running, status: "done" }])
  })

  it("rejects invalid stored payloads", () => {
    sessionStorage.setItem(subagentRunsStorageKey(scope, sessionId), JSON.stringify([{ id: "x" }]))
    expect(readStoredSubagentRuns(scope, sessionId)).toEqual([])
  })
})
