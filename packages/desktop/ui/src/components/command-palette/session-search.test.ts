import { describe, expect, test } from "bun:test"
import { timestampOf, type SessionSearchHit, type SessionSearchRequest } from "@ellmgate-ai/sdk"
import { createSessionSearch } from "./session-search"

const match = { messageId: "message", blockId: "block", excerpt: "The approved forecast" }
const timestamp = timestampOf(Date.parse("2026-01-01T00:00:00.000Z"))

function hit(id: string, workspacePath = "/a", archived = false): SessionSearchHit {
  return {
    session: {
      id,
      workspacePath,
      workspaceId: "workspace",
      slug: id,
      engineVersion: "1.0.0",
      title: "Chat " + id,
      createdAt: timestamp,
      updatedAt: timestamp,
      archivedAt: archived ? timestamp : undefined,
    },
    textMatch: match,
  }
}

const setup = (fetch: Parameters<typeof createSessionSearch>[0]["fetch"]) =>
  createSessionSearch({
    root: () => "/a",
    describe: (directory) => directory,
    directoryFor: (path) => (path === "/a" ? path : undefined),
    untitled: () => "Untitled",
    fetch,
  })

describe("header chat search", () => {
  test("searches both archive states within the project and retains exact message targets", async () => {
    const requests: { root: string; request: SessionSearchRequest }[] = []
    const search = setup(async (root, request) => {
      requests.push({ root, request })
      return {
        data: request.archived
          ? [hit("archived", "/a", true)]
          : [hit("open"), hit("other", "/b"), hit("wrong-state", "/a", true)],
        nextCursor: null,
      }
    })
    expect(search.search(" ")).toEqual({ hits: [], hasMore: false })
    const result = await search.search(" forecast ")
    expect(result.hits.map((item) => item.id)).toEqual(["open", "archived"])
    expect(result.hits[0]?.textMatch).toEqual(match)
    expect(result.hasMore).toBe(false)
    expect(requests.map(({ root, request }) => [root, request.query, request.archived])).toEqual([
      ["/a", "forecast", false],
      ["/a", "forecast", true],
    ])
  })

  test("continues at the last cursor after a bounded search and preserves earlier hits", async () => {
    const search = setup(async (_root, request) => {
      if (request.archived) return { data: [], nextCursor: null }
      const cursor = Number(request.cursor ?? "0")
      return {
        data: cursor === 0 ? [hit("first")] : cursor === 5 ? [hit("last")] : [],
        nextCursor: cursor === 5 ? null : String(cursor + 1),
      }
    })
    expect((await search.search("forecast")).hits.map((item) => item.id)).toEqual(["first"])
    expect(await search.more()).toMatchObject({ hits: [{ id: "first" }], hasMore: true })
    const result = await search.more()
    expect(result.hits.map((item) => item.id)).toEqual(["first", "last"])
    expect(result.hasMore).toBe(false)
  })

  test("cancels prior work when the query changes", async () => {
    const calls: string[] = []
    const search = setup(async (_root, request) => {
      calls.push(request.query)
      return { data: [], nextCursor: null }
    })
    const previous = search.search("old")
    await search.search("new")
    expect(await previous).toEqual({ hits: [], hasMore: false })
    expect(calls).toEqual(["new", "new"])
  })
})
