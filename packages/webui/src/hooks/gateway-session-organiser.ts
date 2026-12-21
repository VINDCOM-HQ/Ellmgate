import { createMemo, createResource, onCleanup, type Accessor } from "solid-js"
import type { GatewayClient, GatewayFolder, GatewaySession } from "@/api/gateway-client"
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

  const sessionFolders = createMemo(() => new Map(rawSessions().map((session) => [session.id, session.folderId])))

  function folderIdOf(sessionId: string): string | null {
    return sessionFolders().get(sessionId) ?? null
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
  async function renameFolder(folderId: string, name: string): Promise<boolean> {
    setFlowError(null)
    try {
      await client.renameFolder(folderId, name)
      await foldersApi.refetch()
      broadcast.notify("folder.list.changed")
      return true
    } catch (e) {
      setFlowError(messageFromError(e))
      return false
    }
  }
  async function deleteFolder(folderId: string): Promise<boolean> {
    setFlowError(null)
    try {
      await client.deleteFolder(folderId)
      await foldersApi.refetch()
      await refetchSessions()
      broadcast.notify("folder.list.changed")
      broadcast.notify("session.list.changed")
      return true
    } catch (e) {
      setFlowError(messageFromError(e))
      return false
    }
  }
  async function setSessionFolder(sessionId: string, folderId: string | null): Promise<boolean> {
    setFlowError(null)
    try {
      await client.setSessionFolder(sessionId, folderId)
      await refetchSessions()
      broadcast.notify("session.list.changed")
      return true
    } catch (e) {
      setFlowError(messageFromError(e))
      return false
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
    archiveSession,
    renameSession,
  }
}
