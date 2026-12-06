import { createMemo, createResource, onCleanup, type Accessor } from "solid-js"
import type {
  CreateShareRequest,
  GatewayClient,
  GatewayFolder,
  GatewaySession,
  ShareAudienceResponse,
  ShareInfo,
  SharedView,
} from "@/api/gateway-client"
import type { SessionBroadcast } from "@/utils/session-broadcast"
import { messageFromError } from "@/utils/gateway-error-message"

export type GatewaySessionOrganiserOptions = {
  client: GatewayClient
  broadcast: SessionBroadcast
  rawSessions: Accessor<GatewaySession[]>
  refetchSessions: () => unknown
  selectedSessionId: Accessor<string | null>
  setSelectedSessionId: (sessionId: string | null) => void
  setFlowError: (message: string | null) => void
}

export function createGatewaySessionOrganiser(options: GatewaySessionOrganiserOptions) {
  const { client, broadcast, rawSessions, refetchSessions, selectedSessionId, setSelectedSessionId, setFlowError } =
    options

  const [folders, foldersApi] = createResource<GatewayFolder[], true>(
    () => true,
    async (): Promise<GatewayFolder[]> => {
      try {
        return await client.listFolders()
      } catch (e) {
        setFlowError(messageFromError(e))
        return []
      }
    },
  )
  const foldersList = createMemo<GatewayFolder[]>(() => folders.latest ?? folders() ?? [])

  onCleanup(
    broadcast.listen({
      "folder.list.changed": () => {
        void foldersApi.refetch()
      },
    }),
  )

  function folderIdOf(sessionId: string): string | null {
    return rawSessions().find((s) => s.id === sessionId)?.folderId ?? null
  }

  async function createFolder(name: string): Promise<string | null> {
    setFlowError(null)
    try {
      const f = await client.createFolder(name)
      await foldersApi.refetch()
      broadcast.notify("folder.list.changed")
      return f.id
    } catch (e) {
      setFlowError(messageFromError(e))
      return null
    }
  }
  async function renameFolder(folderId: string, name: string): Promise<void> {
    setFlowError(null)
    try {
      await client.renameFolder(folderId, name)
      await foldersApi.refetch()
      broadcast.notify("folder.list.changed")
    } catch (e) {
      setFlowError(messageFromError(e))
    }
  }
  async function deleteFolder(folderId: string): Promise<void> {
    setFlowError(null)
    try {
      await client.deleteFolder(folderId)
      await foldersApi.refetch()
      await refetchSessions()
      broadcast.notify("folder.list.changed")
      broadcast.notify("session.list.changed")
    } catch (e) {
      setFlowError(messageFromError(e))
    }
  }
  async function setSessionFolder(sessionId: string, folderId: string | null): Promise<void> {
    setFlowError(null)
    try {
      await client.setSessionFolder(sessionId, folderId)
      await refetchSessions()
      broadcast.notify("session.list.changed")
    } catch (e) {
      setFlowError(messageFromError(e))
    }
  }

  const archivedIds = createMemo<Set<string>>(
    () =>
      new Set(
        rawSessions()
          .filter((s) => s.archivedAt != null)
          .map((s) => s.id),
      ),
  )

  function tagsOf(sessionId: string): string[] {
    return rawSessions().find((s) => s.id === sessionId)?.tags ?? []
  }

  const allTags = createMemo<string[]>(() => {
    const set = new Set<string>()
    for (const s of rawSessions()) {
      if (s.archivedAt != null) continue
      for (const t of s.tags ?? []) set.add(t)
    }
    return [...set].sort((a, b) => a.localeCompare(b))
  })

  async function archiveSession(sessionId: string, archived: boolean): Promise<void> {
    setFlowError(null)
    try {
      await client.setArchived(sessionId, archived)
      if (archived && selectedSessionId() === sessionId) setSelectedSessionId(null)
      await refetchSessions()
      broadcast.notify("session.list.changed")
    } catch (e) {
      setFlowError(messageFromError(e))
    }
  }

  async function shareSession(sessionId: string, request: CreateShareRequest): Promise<ShareInfo> {
    return client.createShare(sessionId, request)
  }
  async function loadShareAudience(query: string): Promise<ShareAudienceResponse> {
    return client.getShareAudience(query)
  }
  async function unshareSession(sessionId: string): Promise<boolean> {
    setFlowError(null)
    try {
      await client.revokeShare(sessionId)
      return true
    } catch (e) {
      setFlowError(messageFromError(e))
      return false
    }
  }
  async function loadShared(shareId: string): Promise<SharedView | null> {
    try {
      return await client.getShared(shareId)
    } catch (e) {
      setFlowError(messageFromError(e))
      return null
    }
  }

  async function setTags(sessionId: string, tags: string[]): Promise<void> {
    setFlowError(null)
    try {
      await client.setTags(sessionId, tags)
      await refetchSessions()
      broadcast.notify("session.list.changed")
    } catch (e) {
      setFlowError(messageFromError(e))
    }
  }

  async function renameSession(sessionId: string, title: string): Promise<void> {
    const trimmed = title.trim()
    if (!trimmed) return
    setFlowError(null)
    try {
      await client.renameSession(sessionId, trimmed)
      await refetchSessions()
      broadcast.notify("session.list.changed")
    } catch (e) {
      setFlowError(messageFromError(e))
    }
  }

  return {
    foldersList,
    folderIdOf,
    createFolder,
    renameFolder,
    deleteFolder,
    setSessionFolder,
    archivedIds,
    tagsOf,
    allTags,
    archiveSession,
    shareSession,
    loadShareAudience,
    unshareSession,
    loadShared,
    setTags,
    renameSession,
  }
}
