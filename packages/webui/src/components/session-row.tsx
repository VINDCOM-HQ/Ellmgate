import type { Accessor, Setter } from "solid-js"
import { For, Show, createSignal } from "solid-js"
import { ShareDialog } from "@/components/share-dialog"
import type { useGatewayChat } from "@/hooks/use-gateway-chat"
import { formatSessionTitleForDisplay } from "@/utils/session-title"
import type { ThreadSession } from "@/types/chat-thread"
import type { WebuiHealth } from "@/app-helpers"

type ChatApi = ReturnType<typeof useGatewayChat>

export function SessionRow(props: {
  s: ThreadSession
  chat: ChatApi
  health: () => WebuiHealth
  pinnedIds: Accessor<Set<string>>
  togglePin: (id: string) => void
  openRowMenuId: Accessor<string | null>
  setOpenRowMenuId: Setter<string | null>
  renamingSessionId: Accessor<string | null>
  taggingSessionId: Accessor<string | null>
  renameDraft: Accessor<string>
  setRenameDraft: Setter<string>
  tagDraft: Accessor<string>
  setTagDraft: Setter<string>
  startRename: (id: string, currentTitle: string) => void
  commitRename: () => void
  cancelRename: () => void
  startTagging: (id: string) => void
  commitTags: () => void
  cancelTagging: () => void
  activeFolderFilter: Accessor<string | "ungrouped" | null>
  setActiveFolderFilter: Setter<string | "ungrouped" | null>
  activeTagFilter: Accessor<string | null>
  setActiveTagFilter: Setter<string | null>
  folderNameById: (id: string) => string
  promptNewFolderFor: (sessionId: string) => void
  rowMenuItemClass: string
}) {
  const {
    s,
    chat,
    health,
    pinnedIds,
    togglePin,
    openRowMenuId,
    setOpenRowMenuId,
    renamingSessionId,
    taggingSessionId,
    renameDraft,
    setRenameDraft,
    tagDraft,
    setTagDraft,
    startRename,
    commitRename,
    cancelRename,
    startTagging,
    commitTags,
    cancelTagging,
    activeFolderFilter,
    setActiveFolderFilter,
    activeTagFilter,
    setActiveTagFilter,
    folderNameById,
    promptNewFolderFor,
    rowMenuItemClass,
  } = props
  const [shareOpen, setShareOpen] = createSignal(false)
  return (
    <>
      <Show when={shareOpen()}>
        <ShareDialog
          sessionTitle={formatSessionTitleForDisplay(s.title)}
          origin={window.location.origin}
          onClose={() => setShareOpen(false)}
          loadAudience={(query) => chat.loadShareAudience(query)}
          share={(request) => chat.shareSession(s.id, request)}
          unshare={() => chat.unshareSession(s.id)}
        />
      </Show>
      <div
        class="group flex w-full min-w-0 items-center gap-0.5 rounded-lg py-0.5 pl-1 pr-0.5 transition-colors hover:bg-[color:var(--webui-hover-subtle)]"
        classList={{
          "bg-[color:var(--webui-selected-row)]": chat.selectedSessionId() === s.id,
        }}
      >
        <Show
          when={renamingSessionId() === s.id}
          fallback={
            <Show
              when={taggingSessionId() === s.id}
              fallback={
                <>
                  <Show when={pinnedIds().has(s.id)}>
                    <span class="flex h-8 w-5 shrink-0 items-center justify-center text-amber-400" aria-hidden="true">
                      <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor">
                        <path d="M12 2l2.9 6.1 6.6.6-5 4.4 1.5 6.5L12 16.9 6 19.6l1.5-6.5-5-4.4 6.6-.6z" />
                      </svg>
                    </span>
                  </Show>
                  <div class="flex min-w-0 flex-1 flex-col">
                    <button
                      type="button"
                      class="min-w-0 w-full truncate rounded-md px-2 py-2 text-left type-body-sm transition-colors hover:bg-[color:var(--webui-hover-faint)]"
                      classList={{
                        "text-foreground": chat.selectedSessionId() === s.id,
                        "text-muted-foreground": chat.selectedSessionId() !== s.id,
                      }}
                      onClick={() => chat.setSelectedSessionId(s.id)}
                      onDblClick={() => startRename(s.id, s.title)}
                      title={
                        chat.sessionSealedUnavailable(s.id)
                          ? "This chat was encrypted with a previous gateway key. Delete it to remove, or rename to store a new title."
                          : undefined
                      }
                    >
                      <span
                        classList={{
                          italic: chat.sessionSealedUnavailable(s.id),
                        }}
                      >
                        {formatSessionTitleForDisplay(s.title)}
                      </span>
                    </button>
                    <Show when={chat.tagsOf(s.id).length > 0 || chat.folderIdOf(s.id) != null}>
                      <div class="flex flex-wrap gap-1 px-2 pb-1">
                        <Show when={chat.folderIdOf(s.id)}>
                          {(fid) => (
                            <button
                              type="button"
                              class="rounded bg-amber-400/15 px-1.5 py-0.5 text-[10px] leading-none text-amber-300/90 transition-colors hover:text-amber-200"
                              onClick={(e) => {
                                e.stopPropagation()
                                setActiveFolderFilter(activeFolderFilter() === fid() ? null : fid())
                              }}
                              title={`Folder: ${folderNameById(fid())}`}
                            >
                              📁 {folderNameById(fid())}
                            </button>
                          )}
                        </Show>
                        <For each={chat.tagsOf(s.id)}>
                          {(t) => (
                            <button
                              type="button"
                              class="rounded bg-[color:var(--webui-hover-medium)] px-1.5 py-0.5 text-[10px] leading-none text-muted-foreground transition-colors hover:text-foreground"
                              onClick={(e) => {
                                e.stopPropagation()
                                setActiveTagFilter(activeTagFilter() === t ? null : t)
                              }}
                              title={`Filter by “${t}”`}
                            >
                              {t}
                            </button>
                          )}
                        </For>
                      </div>
                    </Show>
                  </div>
                  <div class="relative shrink-0">
                    <button
                      type="button"
                      class="flex h-8 w-8 items-center justify-center rounded-md text-subtle-foreground opacity-0 transition-colors hover:bg-[color:var(--webui-hover-medium)] hover:text-foreground group-hover:opacity-100 group-focus-within:opacity-100"
                      classList={{
                        "opacity-100 bg-[color:var(--webui-hover-medium)] text-foreground": openRowMenuId() === s.id,
                      }}
                      aria-label={`Chat actions: ${formatSessionTitleForDisplay(s.title)}`}
                      aria-haspopup="menu"
                      aria-expanded={openRowMenuId() === s.id}
                      onClick={(e) => {
                        e.stopPropagation()
                        setOpenRowMenuId(openRowMenuId() === s.id ? null : s.id)
                      }}
                    >
                      <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                        <circle cx="5" cy="12" r="1.6" />
                        <circle cx="12" cy="12" r="1.6" />
                        <circle cx="19" cy="12" r="1.6" />
                      </svg>
                    </button>
                    <Show when={openRowMenuId() === s.id}>
                      <button
                        type="button"
                        class="fixed inset-0 z-20 cursor-default"
                        aria-hidden="true"
                        tabindex={-1}
                        onClick={(e) => {
                          e.stopPropagation()
                          setOpenRowMenuId(null)
                        }}
                      />
                      <div
                        role="menu"
                        class="absolute right-0 top-full z-30 mt-1 min-w-[150px] overflow-hidden rounded-lg border border-border bg-[var(--webui-composer-bg)] py-1 shadow-lg"
                      >
                        <button
                          type="button"
                          role="menuitem"
                          class={rowMenuItemClass}
                          onClick={(e) => {
                            e.stopPropagation()
                            setOpenRowMenuId(null)
                            togglePin(s.id)
                          }}
                        >
                          {pinnedIds().has(s.id) ? "Unpin" : "Pin"}
                        </button>
                        <button
                          type="button"
                          role="menuitem"
                          class={rowMenuItemClass}
                          disabled={chat.sending() || health().state !== "ok"}
                          onClick={(e) => {
                            e.stopPropagation()
                            setOpenRowMenuId(null)
                            startRename(s.id, s.title)
                          }}
                        >
                          Rename
                        </button>
                        <button
                          type="button"
                          role="menuitem"
                          class={rowMenuItemClass}
                          disabled={health().state !== "ok"}
                          onClick={(e) => {
                            e.stopPropagation()
                            setOpenRowMenuId(null)
                            void chat.exportSession(s.id)
                          }}
                        >
                          Export
                        </button>
                        <button
                          type="button"
                          role="menuitem"
                          class={rowMenuItemClass}
                          disabled={chat.sending() || health().state !== "ok"}
                          onClick={(e) => {
                            e.stopPropagation()
                            setOpenRowMenuId(null)
                            startTagging(s.id)
                          }}
                        >
                          Edit tags…
                        </button>
                        <button
                          type="button"
                          role="menuitem"
                          class={rowMenuItemClass}
                          disabled={chat.sending() || health().state !== "ok"}
                          onClick={(e) => {
                            e.stopPropagation()
                            setOpenRowMenuId(null)
                            setShareOpen(true)
                          }}
                        >
                          Share…
                        </button>
                        <button
                          type="button"
                          role="menuitem"
                          class={rowMenuItemClass}
                          disabled={chat.sending() || health().state !== "ok"}
                          onClick={(e) => {
                            e.stopPropagation()
                            setOpenRowMenuId(null)
                            void chat.unshareSession(s.id)
                          }}
                        >
                          Unshare
                        </button>
                        <button
                          type="button"
                          role="menuitem"
                          class={rowMenuItemClass}
                          disabled={chat.sending() || health().state !== "ok"}
                          onClick={(e) => {
                            e.stopPropagation()
                            setOpenRowMenuId(null)
                            void chat.archiveSession(s.id, true)
                          }}
                        >
                          Archive
                        </button>
                        <div class="my-1 border-t border-border" />
                        <div class="px-3 py-0.5 text-[10px] uppercase tracking-wide text-subtle-foreground">
                          Move to folder
                        </div>
                        <Show when={chat.folderIdOf(s.id) != null}>
                          <button
                            type="button"
                            role="menuitem"
                            class={rowMenuItemClass}
                            onClick={(e) => {
                              e.stopPropagation()
                              setOpenRowMenuId(null)
                              void chat.setSessionFolder(s.id, null)
                            }}
                          >
                            Remove from folder
                          </button>
                        </Show>
                        <For each={chat.foldersList()}>
                          {(f) => (
                            <Show when={chat.folderIdOf(s.id) !== f.id}>
                              <button
                                type="button"
                                role="menuitem"
                                class={rowMenuItemClass}
                                disabled={chat.sending() || health().state !== "ok"}
                                onClick={(e) => {
                                  e.stopPropagation()
                                  setOpenRowMenuId(null)
                                  void chat.setSessionFolder(s.id, f.id)
                                }}
                              >
                                📁 {f.name}
                              </button>
                            </Show>
                          )}
                        </For>
                        <button
                          type="button"
                          role="menuitem"
                          class={rowMenuItemClass}
                          disabled={chat.sending() || health().state !== "ok"}
                          onClick={(e) => {
                            e.stopPropagation()
                            setOpenRowMenuId(null)
                            promptNewFolderFor(s.id)
                          }}
                        >
                          + New folder…
                        </button>
                        <div class="my-1 border-t border-border" />
                        <button
                          type="button"
                          role="menuitem"
                          class={`${rowMenuItemClass} text-red-500`}
                          disabled={chat.sending() || chat.deletingSessionId() === s.id || health().state !== "ok"}
                          onClick={(e) => {
                            e.stopPropagation()
                            setOpenRowMenuId(null)
                            const label = formatSessionTitleForDisplay(s.title)
                            if (
                              !window.confirm(
                                `Delete “${label}”?\n\nThis removes the chat and its history from the agent. This cannot be undone.`,
                              )
                            ) {
                              return
                            }
                            void chat.deleteSession(s.id)
                          }}
                        >
                          Delete
                        </button>
                      </div>
                    </Show>
                  </div>
                </>
              }
            >
              <input
                type="text"
                class="min-w-0 w-full flex-1 rounded-md border border-border bg-transparent px-2 py-1.5 type-body-sm text-foreground outline-none"
                placeholder="tags, comma separated"
                value={tagDraft()}
                ref={(el) => queueMicrotask(() => el?.focus())}
                onInput={(e) => setTagDraft(e.currentTarget.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault()
                    commitTags()
                  } else if (e.key === "Escape") {
                    e.preventDefault()
                    cancelTagging()
                  }
                }}
                onBlur={() => commitTags()}
              />
            </Show>
          }
        >
          <input
            type="text"
            class="min-w-0 w-full flex-1 rounded-md border border-border bg-transparent px-2 py-1.5 type-body-sm text-foreground outline-none"
            value={renameDraft()}
            ref={(el) => queueMicrotask(() => el?.select())}
            onInput={(e) => setRenameDraft(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault()
                commitRename()
              } else if (e.key === "Escape") {
                e.preventDefault()
                cancelRename()
              }
            }}
            onBlur={() => cancelRename()}
          />
        </Show>
      </div>
    </>
  )
}
