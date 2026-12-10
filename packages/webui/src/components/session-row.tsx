import type { Accessor, Setter } from "solid-js"
import { For, Show, createSignal } from "solid-js"
import { NewFolderDialog } from "@/components/new-folder-dialog"
import { folderMenuMaxHeight, folderMenuOptions } from "@/components/session-folder-menu"
import { SessionRenameInput } from "@/components/session-rename-input"
import { ShareDialog } from "@/components/share-dialog"
import type { useGatewayChat } from "@/hooks/use-gateway-chat"
import { formatSessionTitleForDisplay } from "@/utils/session-title"
import type { ThreadSession } from "@/types/chat-thread"
import type { WebuiHealth } from "@/app-helpers"

type ChatApi = ReturnType<typeof useGatewayChat>

function SharedIcon() {
  return (
    <svg
      width="12"
      height="12"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="2"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
    >
      <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
      <circle cx="9" cy="7" r="4" />
      <path d="M22 21v-2a4 4 0 0 0-3-3.87" />
      <path d="M16 3.13a4 4 0 0 1 0 7.75" />
    </svg>
  )
}

export function SessionRow(props: {
  s: ThreadSession
  chat: ChatApi
  health: () => WebuiHealth
  openRowMenuId: Accessor<string | null>
  setOpenRowMenuId: Setter<string | null>
  renamingSessionId: Accessor<string | null>
  renameDraft: Accessor<string>
  setRenameDraft: Setter<string>
  startRename: (id: string, currentTitle: string) => void
  commitRename: () => void
  cancelRename: () => void
  activeFolderFilter: Accessor<string | "ungrouped" | null>
  setActiveFolderFilter: Setter<string | "ungrouped" | null>
  folderNameById: (id: string) => string
  createFolderFor: (sessionId: string, name: string) => Promise<void>
  rowMenuItemClass: string
}) {
  const {
    s,
    chat,
    health,
    openRowMenuId,
    setOpenRowMenuId,
    renamingSessionId,
    renameDraft,
    setRenameDraft,
    startRename,
    commitRename,
    cancelRename,
    activeFolderFilter,
    setActiveFolderFilter,
    folderNameById,
    createFolderFor,
    rowMenuItemClass,
  } = props
  const [shareOpen, setShareOpen] = createSignal(false)
  const [newFolderOpen, setNewFolderOpen] = createSignal(false)
  return (
    <>
      <Show when={shareOpen()}>
        <ShareDialog
          sessionTitle={formatSessionTitleForDisplay(s.title)}
          origin={window.location.origin}
          onClose={() => setShareOpen(false)}
          shared={chat.sessionShared(s.id)}
          loadAudience={(query) => chat.loadShareAudience(query)}
          share={(request) => chat.shareSession(s.id, request)}
          loadAccess={() => chat.loadShareAccess(s.id)}
          updateAccess={(request) => chat.updateShareAccess(s.id, request)}
          unshare={() => chat.unshareSession(s.id)}
        />
      </Show>
      <Show when={newFolderOpen()}>
        <NewFolderDialog
          onCreate={(name) => void createFolderFor(s.id, name)}
          onClose={() => setNewFolderOpen(false)}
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
            <>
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
                  <Show when={chat.sessionShared(s.id)}>
                    <span
                      class="ml-1.5 inline-flex align-middle text-subtle-foreground"
                      title="Shared"
                      data-testid="session-shared-indicator"
                    >
                      <SharedIcon />
                      <span class="sr-only">Shared</span>
                    </span>
                  </Show>
                </button>
                <Show when={chat.folderIdOf(s.id) != null}>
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
                    chat.ensureSharePolicy()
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
                      disabled={chat.sending() || health().state !== "ok"}
                      onClick={(e) => {
                        e.stopPropagation()
                        setOpenRowMenuId(null)
                        startRename(s.id, s.title)
                      }}
                    >
                      Rename
                    </button>
                    <Show when={chat.downloadAllowed()}>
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
                    </Show>
                    <Show when={chat.sessionShared(s.id) || chat.sharingAllowed()}>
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
                        {chat.sessionShared(s.id) ? "Manage access…" : "Share…"}
                      </button>
                    </Show>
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
                    <div
                      class="overflow-y-auto"
                      style={{ "max-height": folderMenuMaxHeight() }}
                      data-testid="session-folder-options"
                    >
                      <For each={folderMenuOptions(chat.foldersList(), chat.folderIdOf(s.id))}>
                        {(f) => (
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
                            <span class="truncate">📁 {f.name}</span>
                          </button>
                        )}
                      </For>
                    </div>
                    <button
                      type="button"
                      role="menuitem"
                      class={rowMenuItemClass}
                      disabled={chat.sending() || health().state !== "ok"}
                      onClick={(e) => {
                        e.stopPropagation()
                        setOpenRowMenuId(null)
                        setNewFolderOpen(true)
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
          <SessionRenameInput
            value={renameDraft()}
            onInput={setRenameDraft}
            onCommit={commitRename}
            onCancel={cancelRename}
          />
        </Show>
      </div>
    </>
  )
}
