import { describe, expect, test } from "bun:test"
import { collectOpenProjectDeepLinks, drainPendingDeepLinks, parseDeepLink } from "./deep-links"
import { type AgentSession, timestampOf } from "@ellmgate-ai/sdk"
import {
  childMapByParent,
  displayName,
  errorMessage,
  filterSessionsByTitle,
  getDraggableId,
  sortSessions,
  sortedRootSessions,
  syncWorkspaceOrder,
  workspaceKey,
} from "./helpers"

describe("layout deep links", () => {
  test("parses open-project deep links", () => {
    expect(parseDeepLink("ellmgate://open-project?directory=/tmp/demo")).toBe("/tmp/demo")
  })

  test("ignores non-project deep links", () => {
    expect(parseDeepLink("ellmgate://other?directory=/tmp/demo")).toBeUndefined()
    expect(parseDeepLink("https://example.com")).toBeUndefined()
  })

  test("collects only valid open-project directories", () => {
    const result = collectOpenProjectDeepLinks([
      "ellmgate://open-project?directory=/a",
      "ellmgate://other?directory=/b",
      "ellmgate://open-project?directory=/c",
    ])
    expect(result).toEqual(["/a", "/c"])
  })

  test("drains global deep links once", () => {
    const target = {
      __ELLMGATE__: {
        deepLinks: ["ellmgate://open-project?directory=/a"],
      },
    } as unknown as Window & { __ELLMGATE__?: { deepLinks?: string[] } }

    expect(drainPendingDeepLinks(target)).toEqual(["ellmgate://open-project?directory=/a"])
    expect(drainPendingDeepLinks(target)).toEqual([])
  })
})

describe("layout workspace helpers", () => {
  test("normalizes trailing slash in workspace key", () => {
    expect(workspaceKey("/tmp/demo///")).toBe("/tmp/demo")
    expect(workspaceKey("C:\\tmp\\demo\\\\")).toBe("C:\\tmp\\demo")
  })

  test("keeps local first while preserving known order", () => {
    const result = syncWorkspaceOrder("/root", ["/root", "/b", "/c"], ["/root", "/c", "/a", "/b"])
    expect(result).toEqual(["/root", "/c", "/b"])
  })

  test("extracts draggable id safely", () => {
    expect(getDraggableId({ draggable: { id: "x" } })).toBe("x")
    expect(getDraggableId({ draggable: { id: 42 } })).toBeUndefined()
    expect(getDraggableId(null)).toBeUndefined()
  })

  test("formats fallback project display name", () => {
    expect(displayName({ worktree: "/tmp/app" })).toBe("app")
    expect(displayName({ worktree: "/tmp/app", name: "My App" })).toBe("My App")
  })

  test("extracts api error message and fallback", () => {
    expect(errorMessage({ error: { code: "not_found", message: "boom", status: 404 } }, "fallback")).toBe("boom")
    expect(errorMessage({ data: { message: "old" } }, "fallback")).toBe("fallback")
    expect(errorMessage(new Error("broken"), "fallback")).toBe("broken")
    expect(errorMessage("unknown", "fallback")).toBe("fallback")
  })
})

const session = (id: string, updated: number, extra: Partial<AgentSession> = {}) =>
  ({
    id,
    workspacePath: "/repo",
    title: id,
    createdAt: timestampOf(updated),
    updatedAt: timestampOf(updated),
    ...extra,
  }) as AgentSession

describe("session ordering and filtering", () => {
  test("puts recently active sessions first by id, then older ones by recency", () => {
    const now = 1_000_000
    const ordered = [
      session("b", now - 1000),
      session("old", now - 600_000),
      session("a", now - 2000),
      session("older", now - 900_000),
    ]
      .toSorted(sortSessions(now))
      .map((entry) => entry.id)
    expect(ordered).toEqual(["a", "b", "old", "older"])
  })

  test("groups child sessions under their parent", () => {
    const map = childMapByParent([
      session("p", 1),
      session("c1", 1, { parentId: "p" }),
      session("c2", 1, { parentId: "p" }),
    ])
    expect(map.get("p")).toEqual(["c1", "c2"])
    expect(map.has("c1")).toBe(false)
  })

  test("filters sessions by a case-insensitive title match", () => {
    const sessions = [{ title: "Fix Login" }, { title: "Deploy" }, {}]
    expect(filterSessionsByTitle(sessions, "  login ")).toEqual([{ title: "Fix Login" }])
    expect(filterSessionsByTitle(sessions, "")).toBe(sessions)
  })
})

describe("sortedRootSessions", () => {
  test("lists a folder's chats even before its store has loaded the folder paths", () => {
    const now = 1_000_000
    const sessions = [session("a", now - 1000, { workspacePath: "/home/me" }), session("b", now - 2000)]
    expect(sortedRootSessions(sessions, "/home/me", now).map((entry) => entry.id)).toEqual(["a"])
  })

  test("leaves out sub-agent, archived and other-folder sessions", () => {
    const now = 1_000_000
    const sessions = [
      session("root", now - 1000),
      session("child", now - 1000, { parentId: "root" }),
      session("gone", now - 1000, { archivedAt: timestampOf(now) }),
      session("elsewhere", now - 1000, { workspacePath: "/other" }),
    ]
    expect(sortedRootSessions(sessions, "/repo/", now).map((entry) => entry.id)).toEqual(["root"])
  })
})
