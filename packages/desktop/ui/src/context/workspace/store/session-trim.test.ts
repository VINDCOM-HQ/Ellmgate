import { describe, expect, test } from "bun:test"
import { type AgentSession, type ApprovalRequest, timestampOf } from "@ellmgate-ai/sdk"
import { trimSessions } from "./session-trim"

const session = (input: { id: string; parentId?: string; created: number; updated?: number; archived?: number }) =>
  ({
    id: input.id,
    parentId: input.parentId,
    createdAt: timestampOf(input.created),
    updatedAt: timestampOf(input.updated ?? input.created),
    archivedAt: input.archived === undefined ? undefined : timestampOf(input.archived),
  }) as AgentSession

const HOUR_MS = 60 * 60 * 1000

describe("trimSessions", () => {
  test("keeps the newest roots up to the limit and recent roots beyond it, newest first", () => {
    const now = 1_000_000
    const list = [
      session({ id: "a", created: now - 100_000 }),
      session({ id: "b", created: now - 90_000 }),
      session({ id: "c", created: now - 80_000 }),
      session({ id: "d", created: now - 70_000, updated: now - 1_000 }),
      session({ id: "e", created: now - 60_000, archived: now - 10 }),
    ]

    const result = trimSessions(list, { limit: 2, permission: {}, now })
    expect(result.map((x) => x.id)).toEqual(["d", "c", "b", "a"])
  })

  test("drops old roots beyond the limit", () => {
    const now = 100 * HOUR_MS
    const list = [
      session({ id: "new", created: now - HOUR_MS }),
      session({ id: "older", created: now - 2 * HOUR_MS }),
      session({ id: "stale", created: now - 50 * HOUR_MS }),
    ]
    expect(trimSessions(list, { limit: 1, permission: {}, now }).map((x) => x.id)).toEqual(["new", "older"])
  })

  test("keeps children when root is kept, an approval waits, or child is recent", () => {
    const now = 1_000_000
    const list = [
      session({ id: "root-1", created: now - 1000 }),
      session({ id: "root-2", created: now - 2000 }),
      session({ id: "z-root", created: now - 30_000_000 }),
      session({ id: "child-kept-by-root", parentId: "root-1", created: now - 20_000_000 }),
      session({ id: "child-kept-by-approval", parentId: "z-root", created: now - 20_000_000 }),
      session({ id: "child-kept-by-recency", parentId: "z-root", created: now - 500 }),
      session({ id: "child-trimmed", parentId: "z-root", created: now - 20_000_000 }),
    ]

    const result = trimSessions(list, {
      limit: 2,
      permission: {
        "child-kept-by-approval": [{ id: "ap-1" } as ApprovalRequest],
      },
      now,
    })

    expect(result.map((x) => x.id)).toEqual([
      "child-kept-by-recency",
      "root-1",
      "root-2",
      "child-kept-by-root",
      "child-kept-by-approval",
    ])
  })
})
