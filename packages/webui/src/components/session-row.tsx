import type { Accessor, Setter } from "solid-js"
import { Show } from "solid-js"
import { DropdownMenu } from "@ellmgate-ai/ui/overlays/dropdown-menu"
import { SessionRenameInput } from "@/components/session-rename-input"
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
  onSelect?: () => void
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
  onShare: () => void
  onMoveToFolder: (sessionId: string) => void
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
    rowMenuItemClass,
  } = props
  const changesDisabled = () => chat.sending() || health().state !== "ok"
  return (
    <div
      class="group webui-session-row"
      classList={{
        "webui-session-current": chat.selectedSessionId() === s.id,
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
                aria-current={chat.selectedSessionId() === s.id ? "page" : undefined}
                onClick={() => {
                  chat.setSelectedSessionId(s.id)
                  props.onSelect?.()
                }}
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
            </div>
            <DropdownMenu
              placement="bottom-end"
              gutter={4}
              modal={false}
              open={openRowMenuId() === s.id}
              onOpenChange={(open) => {
                if (open) {
                  chat.ensureSharePolicy()
                  setOpenRowMenuId(s.id)
                } else setOpenRowMenuId((current) => (current === s.id ? null : current))
              }}
            >
              <DropdownMenu.Trigger
                id={`webui-chat-actions-${s.id}`}
                class="webui-row-actions-trigger"
                aria-label={`Chat actions: ${formatSessionTitleForDisplay(s.title)}`}
              >
                <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                  <circle cx="5" cy="12" r="1.6" />
                  <circle cx="12" cy="12" r="1.6" />
                  <circle cx="19" cy="12" r="1.6" />
                </svg>
              </DropdownMenu.Trigger>
              <DropdownMenu.Portal>
                <DropdownMenu.Content class="webui-row-actions-menu">
                  <DropdownMenu.Item
                    class={rowMenuItemClass}
                    disabled={changesDisabled()}
                    onSelect={() => startRename(s.id, s.title)}
                  >
                    Rename
                  </DropdownMenu.Item>
                  <Show when={chat.downloadAllowed()}>
                    <DropdownMenu.Item
                      class={rowMenuItemClass}
                      disabled={health().state !== "ok"}
                      onSelect={() => void chat.exportSession(s.id)}
                    >
                      Export
                    </DropdownMenu.Item>
                  </Show>
                  <Show when={chat.sessionShared(s.id) || chat.sharingAllowed()}>
                    <DropdownMenu.Item
                      class={rowMenuItemClass}
                      disabled={changesDisabled()}
                      onSelect={() => {
                        setOpenRowMenuId(null)
                        props.onShare()
                      }}
                    >
                      {chat.sessionShared(s.id) ? "Manage access…" : "Share…"}
                    </DropdownMenu.Item>
                  </Show>
                  <DropdownMenu.Item
                    class={rowMenuItemClass}
                    disabled={changesDisabled()}
                    onSelect={() => void chat.archiveSession(s.id, true)}
                  >
                    Archive
                  </DropdownMenu.Item>
                  <DropdownMenu.Item
                    class={rowMenuItemClass}
                    disabled={changesDisabled()}
                    onSelect={() => {
                      setOpenRowMenuId(null)
                      props.onMoveToFolder(s.id)
                    }}
                  >
                    Move to folder
                  </DropdownMenu.Item>
                  <DropdownMenu.Separator class="my-1 border-t border-border" />
                  <DropdownMenu.Item
                    class={`${rowMenuItemClass} text-[color:var(--ellmgate-error)]`}
                    disabled={changesDisabled() || chat.deletingSessionId() === s.id}
                    onSelect={() => {
                      const label = formatSessionTitleForDisplay(s.title)
                      if (
                        window.confirm(
                          `Delete “${label}”?\n\nThis removes the chat and its history. This cannot be undone.`,
                        )
                      )
                        void chat.deleteSession(s.id)
                    }}
                  >
                    Delete
                  </DropdownMenu.Item>
                </DropdownMenu.Content>
              </DropdownMenu.Portal>
            </DropdownMenu>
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
  )
}
