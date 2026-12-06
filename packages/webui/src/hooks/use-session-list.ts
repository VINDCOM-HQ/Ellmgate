import { createEffect, createMemo, createSignal } from "solid-js"
import type { useAdminChatModels } from "@/hooks/use-admin-chat-models"
import type { useGatewayChat } from "@/hooks/use-gateway-chat"
import { pinnedStorageKey, readPinnedIds } from "@/app-helpers"
import type { ThreadSession } from "@/types/chat-thread"

export type SessionListOptions = {
  chat: ReturnType<typeof useGatewayChat>
  models: ReturnType<typeof useAdminChatModels>
  composerPrefsScope: () => string
}

export function useSessionList(options: SessionListOptions) {
  const { chat, models, composerPrefsScope } = options

  const sessionListSafe = createMemo((): ThreadSession[] | undefined => {
    const r = chat.sessions
    if (r.state === "errored") return undefined
    return (r.latest ?? r()) as ThreadSession[] | undefined
  })

  const [sessionQuery, setSessionQuery] = createSignal("")

  const [pinnedIds, setPinnedIds] = createSignal<Set<string>>(readPinnedIds(composerPrefsScope()))
  createEffect(() => {
    setPinnedIds(readPinnedIds(composerPrefsScope()))
  })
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
  function togglePin(id: string): void {
    const next = new Set(pinnedIds())
    if (next.has(id)) next.delete(id)
    else next.add(id)
    setPinnedIds(next)
    try {
      localStorage.setItem(pinnedStorageKey(composerPrefsScope()), JSON.stringify([...next]))
    } catch {}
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
    const tagF = activeTagFilter()
    const byTag = tagF ? byFolder.filter((s) => chat.tagsOf(s.id).includes(tagF)) : byFolder
    const q = sessionQuery().trim().toLowerCase()
    const base = q ? byTag.filter((s) => (s.title ?? "").toLowerCase().includes(q)) : byTag
    const pinned = pinnedIds()
    if (pinned.size === 0) return base
    return [...base].sort((a, b) => Number(pinned.has(b.id)) - Number(pinned.has(a.id)))
  })

  const archivedSessions = createMemo((): ThreadSession[] => {
    const all = sessionListSafe() ?? []
    const archived = chat.archivedIds()
    const q = sessionQuery().trim().toLowerCase()
    const list = all.filter((s) => archived.has(s.id))
    return q ? list.filter((s) => (s.title ?? "").toLowerCase().includes(q)) : list
  })
  const [archivedExpanded, setArchivedExpanded] = createSignal(false)

  const [activeTagFilter, setActiveTagFilter] = createSignal<string | null>(null)

  const [activeFolderFilter, setActiveFolderFilter] = createSignal<string | "ungrouped" | null>(null)
  function folderNameById(id: string): string {
    return chat.foldersList().find((f) => f.id === id)?.name ?? "Folder"
  }
  function promptNewFolderFor(sessionId: string): void {
    const name = window.prompt("New folder name")?.trim()
    if (!name) return
    void chat.createFolder(name).then((id) => {
      if (id) void chat.setSessionFolder(sessionId, id)
    })
  }

  const [taggingSessionId, setTaggingSessionId] = createSignal<string | null>(null)
  const [tagDraft, setTagDraft] = createSignal("")
  function startTagging(id: string): void {
    setTagDraft(chat.tagsOf(id).join(", "))
    setTaggingSessionId(id)
  }
  function commitTags(): void {
    const id = taggingSessionId()
    setTaggingSessionId(null)
    if (!id) return
    const tags = tagDraft()
      .split(",")
      .map((t) => t.trim())
      .filter(Boolean)
    void chat.setTags(id, tags)
  }
  function cancelTagging(): void {
    setTaggingSessionId(null)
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
    pinnedIds,
    setPinnedIds,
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
    togglePin,
    filteredSessions,
    archivedSessions,
    archivedExpanded,
    setArchivedExpanded,
    activeTagFilter,
    setActiveTagFilter,
    activeFolderFilter,
    setActiveFolderFilter,
    folderNameById,
    promptNewFolderFor,
    taggingSessionId,
    setTaggingSessionId,
    tagDraft,
    setTagDraft,
    startTagging,
    commitTags,
    cancelTagging,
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
