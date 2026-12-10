import { createMemo, createSignal } from "solid-js"
import type { useAdminChatModels } from "@/hooks/use-admin-chat-models"
import type { useGatewayChat } from "@/hooks/use-gateway-chat"
import { removeLegacyPinnedKeys } from "@/app-helpers"
import { folderNameFrom } from "@/components/session-folder-menu"
import type { ThreadSession } from "@/types/chat-thread"

export type SessionListOptions = {
  chat: ReturnType<typeof useGatewayChat>
  models: ReturnType<typeof useAdminChatModels>
}

export function useSessionList(options: SessionListOptions) {
  const { chat, models } = options
  removeLegacyPinnedKeys()

  const sessionListSafe = createMemo((): ThreadSession[] | undefined => {
    const r = chat.sessions
    if (r.state === "errored") return undefined
    return (r.latest ?? r()) as ThreadSession[] | undefined
  })

  const [sessionQuery, setSessionQuery] = createSignal("")

  const [openRowMenuId, setOpenRowMenuId] = createSignal<string | null>(null)
  const rowMenuItemClass =
    "flex w-full items-center px-3 py-1.5 text-left type-body-sm text-foreground transition-colors hover:bg-[color:var(--webui-hover-medium)] disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent"

  const [editingMessageId, setEditingMessageId] = createSignal<string | null>(null)
  const [editDraft, setEditDraft] = createSignal("")
  function beginEdit(messageId: string, current: string): void {
    setEditDraft(current)
    setEditingMessageId(messageId)
  }
  function cancelEdit(): void {
    setEditingMessageId(null)
    setEditDraft("")
  }
  async function commitEdit(messageId: string): Promise<void> {
    const text = editDraft().trim()
    if (!text || chat.sending()) return
    setEditingMessageId(null)
    setEditDraft("")
    await chat.editUserMessage(messageId, text, models.selection()?.modelId)
  }

  const filteredSessions = createMemo((): ThreadSession[] | undefined => {
    const all = sessionListSafe()
    if (!all) return all
    const archived = chat.archivedIds()
    const active = all.filter((s) => !archived.has(s.id))
    const folderF = activeFolderFilter()
    const byFolder =
      folderF == null
        ? active
        : folderF === "ungrouped"
          ? active.filter((s) => chat.folderIdOf(s.id) == null)
          : active.filter((s) => chat.folderIdOf(s.id) === folderF)
    const q = sessionQuery().trim().toLowerCase()
    return q ? byFolder.filter((s) => (s.title ?? "").toLowerCase().includes(q)) : byFolder
  })

  const archivedSessions = createMemo((): ThreadSession[] => {
    const all = sessionListSafe() ?? []
    const archived = chat.archivedIds()
    const q = sessionQuery().trim().toLowerCase()
    const list = all.filter((s) => archived.has(s.id))
    return q ? list.filter((s) => (s.title ?? "").toLowerCase().includes(q)) : list
  })
  const [archivedExpanded, setArchivedExpanded] = createSignal(false)

  const [activeFolderFilter, setActiveFolderFilter] = createSignal<string | "ungrouped" | null>(null)
  function folderNameById(id: string): string {
    return chat.foldersList().find((f) => f.id === id)?.name ?? "Folder"
  }
  async function createFolderFor(sessionId: string, name: string): Promise<void> {
    const folderName = folderNameFrom(name)
    if (!folderName) return
    const id = await chat.createFolder(folderName)
    if (id) await chat.setSessionFolder(sessionId, id)
  }

  const [renamingSessionId, setRenamingSessionId] = createSignal<string | null>(null)
  const [renameDraft, setRenameDraft] = createSignal("")
  function startRename(id: string, currentTitle: string): void {
    setRenameDraft(currentTitle)
    setRenamingSessionId(id)
  }
  function commitRename(): void {
    const id = renamingSessionId()
    const title = renameDraft().trim()
    setRenamingSessionId(null)
    if (id && title) void chat.renameSession(id, title)
  }
  function cancelRename(): void {
    setRenamingSessionId(null)
  }

  return {
    sessionListSafe,
    sessionQuery,
    setSessionQuery,
    openRowMenuId,
    setOpenRowMenuId,
    rowMenuItemClass,
    editingMessageId,
    setEditingMessageId,
    editDraft,
    setEditDraft,
    beginEdit,
    cancelEdit,
    commitEdit,
    filteredSessions,
    archivedSessions,
    archivedExpanded,
    setArchivedExpanded,
    activeFolderFilter,
    setActiveFolderFilter,
    folderNameById,
    createFolderFor,
    renamingSessionId,
    setRenamingSessionId,
    renameDraft,
    setRenameDraft,
    startRename,
    commitRename,
    cancelRename,
  }
}

export type SessionListState = ReturnType<typeof useSessionList>
