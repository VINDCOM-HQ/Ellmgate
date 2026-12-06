import type { Workspace, WorkspaceList } from "@ellmgate-ai/sdk"

export const WORKSPACE_PAGE_SIZE = 200
export const WORKSPACE_PAGE_CAP = 10

export type WorkspaceLister = {
  listWorkspaces(query: { cursor?: string; limit: number }): Promise<{ data?: WorkspaceList }>
}

export async function listAllWorkspaces(
  client: WorkspaceLister,
  cursor?: string,
  pagesLeft: number = WORKSPACE_PAGE_CAP,
): Promise<Workspace[]> {
  const reply = await client.listWorkspaces({ cursor, limit: WORKSPACE_PAGE_SIZE })
  const page = reply.data
  if (!page) return []
  if (!page.nextCursor || pagesLeft <= 1) return page.data
  return [...page.data, ...(await listAllWorkspaces(client, page.nextCursor, pagesLeft - 1))]
}
