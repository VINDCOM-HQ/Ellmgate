import { describe, expect, test } from "bun:test"
import type { Workspace, WorkspaceList } from "@ellmgate-ai/sdk"
import { WORKSPACE_PAGE_CAP, WORKSPACE_PAGE_SIZE, listAllWorkspaces, type WorkspaceLister } from "./workspace-pages"

function workspace(id: string): Workspace {
  return {
    id,
    worktreePath: `/repo/${id}`,
    vcs: "git",
    createdAt: "2026-11-17T00:00:00Z",
    updatedAt: "2026-11-17T00:00:00Z",
    sandboxPaths: [],
  }
}

function pagedLister(pages: readonly WorkspaceList[]) {
  const seen: Array<{ cursor?: string; limit: number }> = []
  const lister: WorkspaceLister = {
    async listWorkspaces(query) {
      seen.push(query)
      const index = query.cursor === undefined ? 0 : Number(query.cursor)
      return { data: pages[index] }
    },
  }
  return { lister, seen }
}

describe("listAllWorkspaces", () => {
  test("follows nextCursor until the last page", async () => {
    const { lister, seen } = pagedLister([
      { data: [workspace("a")], nextCursor: "1" },
      { data: [workspace("b")], nextCursor: null },
    ])
    const all = await listAllWorkspaces(lister)
    expect(all.map((item) => item.id)).toEqual(["a", "b"])
    expect(seen).toEqual([
      { cursor: undefined, limit: WORKSPACE_PAGE_SIZE },
      { cursor: "1", limit: WORKSPACE_PAGE_SIZE },
    ])
  })

  test("stops at the page cap", async () => {
    const pages = Array.from({ length: WORKSPACE_PAGE_CAP + 2 }, (_, index) => ({
      data: [workspace(`w${index}`)],
      nextCursor: String(index + 1),
    }))
    const { lister, seen } = pagedLister(pages)
    const all = await listAllWorkspaces(lister)
    expect(all).toHaveLength(WORKSPACE_PAGE_CAP)
    expect(seen).toHaveLength(WORKSPACE_PAGE_CAP)
  })

  test("answers no workspaces when the engine refuses", async () => {
    const lister: WorkspaceLister = { listWorkspaces: async () => ({}) }
    expect(await listAllWorkspaces(lister)).toEqual([])
  })
})
