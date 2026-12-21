import { createMemo, createSignal } from "solid-js"
import type { useAdminChatModels } from "@/hooks/use-admin-chat-models"
import type { useGatewayChat } from "@/hooks/use-gateway-chat"
import { removeLegacyPinnedKeys } from "@/app-helpers"
import type { ThreadSession } from "@/types/chat-thread"

export type SessionListOptions = {
  chat: ReturnType<typeof useGatewayChat>
  models: Pick<ReturnType<typeof useAdminChatModels>, "selection">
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

  const [activeFolderFilter, setActiveFolderFilter] = createSignal<string | "ungrouped" | null>(null)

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
    return q
      ? byFolder.filter((s) => {
          const folder = chat.folderIdOf(s.id)
          return (
            (s.title ?? "").toLowerCase().includes(q) ||
            (folder != null && folderNameById(folder).toLowerCase().includes(q))
          )
        })
      : byFolder
  })

  const groupedSessions = createMemo(() => {
    const groups = new Map<string, ThreadSession[]>()
    const q = sessionQuery().trim().toLowerCase()
    const filter = activeFolderFilter()
    for (const folder of chat.foldersList()) {
      if ((!filter || filter === folder.id) && folder.name.toLowerCase().includes(q)) groups.set(folder.id, [])
    }
    for (const session of filteredSessions() ?? []) {
      const key = chat.folderIdOf(session.id) ?? "ungrouped"
      const group = groups.get(key)
      if (group) group.push(session)
      else groups.set(key, [session])
    }
    return groups
  })
  const visibleFolderIds = createMemo(() =>
    [...groupedSessions().keys()].sort((a, b) => {
      if (a === b) return 0
      if (a === "ungrouped") return 1
      if (b === "ungrouped") return -1
      return folderNameById(a).localeCompare(folderNameById(b), undefined, { sensitivity: "base" })
    }),
  )

  const archivedSessions = createMemo((): ThreadSession[] => {
    const all = sessionListSafe() ?? []
    const archived = chat.archivedIds()
    const q = sessionQuery().trim().toLowerCase()
    const folder = activeFolderFilter()
    const list = all.filter(
      (s) => archived.has(s.id) && (folder == null || (chat.folderIdOf(s.id) ?? "ungrouped") === folder),
    )
    return q ? list.filter((s) => (s.title ?? "").toLowerCase().includes(q)) : list
  })
  const [archivedExpanded, setArchivedExpanded] = createSignal(false)

  function folderNameById(id: string): string {
    return chat.foldersList().find((f) => f.id === id)?.name ?? "Folder"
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
    groupedSessions,
    visibleFolderIds,
    archivedSessions,
    archivedExpanded,
    setArchivedExpanded,
    activeFolderFilter,
    setActiveFolderFilter,
    folderNameById,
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
