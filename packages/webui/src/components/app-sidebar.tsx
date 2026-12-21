import { For, Show, createEffect, createSignal, onCleanup, type Accessor } from "solid-js"
import "@/styles/sidebar.css"
import type { useGatewayChat } from "@/hooks/use-gateway-chat"
import { formatSessionTitleForDisplay } from "@/utils/session-title"
import {
  WebuiDetailsDockedPanel,
  detailsLeaveButton,
  detailsLeavePanel,
  toggleDetailsIfNoHover,
  webuiPrefersHover,
} from "@/components/details-hover-anchor"
import { SolarAltArrowDown, SolarChatRoundLine, SolarInfoCircle, SolarFolder2 } from "@/components/solar-linear-icons"
import { WEBUI_SIDEBAR_ID, userInitials, type WebuiHealth } from "@/app-helpers"
import { SidebarLogoMark } from "@/components/sidebar-logo-mark"
import { SidebarToggleIcon } from "@/components/sidebar-toggle-icon"
import { SidebarBrand } from "@/components/sidebar-brand"
import type { SidebarBrandSource } from "@/components/sidebar-brand-source"
import { SidebarDetailsPanelContent, UserProfilePanel } from "@/components/sidebar-detail-panels"
import { SessionFolderGroup } from "@/components/session-folder-group"
import { SessionRow } from "@/components/session-row"
import { NewFolderDialog } from "@/components/new-folder-dialog"
import { ShareDialog } from "@/components/share-dialog"
import type { EnterpriseConfigContextValue } from "@/context/enterprise-config"
import type { WebuiEnterpriseSidebarLink } from "@vindcom/platform-core/enterprise-contracts/webui-extension"
import type { SessionListState } from "@/hooks/use-session-list"
import type { SidebarLayoutState } from "@/hooks/use-sidebar-layout"

export type AppSidebarProps = {
  enterprise: EnterpriseConfigContextValue
  chat: ReturnType<typeof useGatewayChat>
  sessions: SessionListState
  layout: SidebarLayoutState
  health: () => WebuiHealth
  serverUrl: () => string
  sidebarBrand: Accessor<SidebarBrandSource>
  sidebarLogoCollapsedSrc: Accessor<string>
  extensionSidebarLinks: Accessor<readonly WebuiEnterpriseSidebarLink[]>
  navigateToRoute: (path: string) => void
}

export function AppSidebar(props: AppSidebarProps) {
  const {
    enterprise,
    chat,
    health,
    serverUrl,
    sidebarBrand,
    sidebarLogoCollapsedSrc,
    extensionSidebarLinks,
    navigateToRoute,
  } = props
  const {
    sessionListSafe,
    sessionQuery,
    setSessionQuery,
    openRowMenuId,
    setOpenRowMenuId,
    rowMenuItemClass,
    groupedSessions,
    visibleFolderIds,
    archivedSessions,
    archivedExpanded,
    setArchivedExpanded,
    activeFolderFilter,
    setActiveFolderFilter,
    folderNameById,
    renamingSessionId,
    renameDraft,
    setRenameDraft,
    startRename,
    commitRename,
    cancelRename,
  } = props.sessions
  const {
    sidebarCollapsed,
    mobileSidebarOpen,
    closeMobileSidebar,
    detailsPopoverOpen,
    setDetailsPopoverOpen,
    userProfileOpen,
    setUserProfileOpen,
    sessionsListExpanded,
    toggleSessionsListExpanded,
    toggleSidebarCollapsed,
    onChatsTabClick,
  } = props.layout

  let sidebarEl: HTMLElement | undefined
  const toggleLabel = () =>
    mobileSidebarOpen() ? "Close sidebar" : sidebarCollapsed() ? "Expand sidebar" : "Collapse sidebar"
  let toggleButton: HTMLButtonElement | undefined

  createEffect(() => {
    if (!mobileSidebarOpen()) return
    queueMicrotask(() => {
      if (mobileSidebarOpen()) toggleButton?.focus()
    })
  })

  function handleDrawerKey(event: KeyboardEvent) {
    if (event.defaultPrevented || !mobileSidebarOpen() || !sidebarEl || !sidebarEl.contains(event.target as Node))
      return
    if (event.key === "Escape") {
      if (renamingSessionId()) return
      event.stopPropagation()
      event.preventDefault()
      if (userProfileOpen()) {
        setUserProfileOpen(false)
        userProfileTriggerEl?.focus()
      } else if (detailsPopoverOpen()) {
        setDetailsPopoverOpen(false)
        detailsDockedButtonEl?.focus()
      } else if (openRowMenuId()) {
        sidebarEl.querySelector<HTMLButtonElement>('[aria-haspopup="menu"][aria-expanded="true"]')?.focus()
        setOpenRowMenuId(null)
      } else closeMobileSidebar()
      return
    }
    if (event.key !== "Tab") return
    const controls = [
      ...sidebarEl.querySelectorAll<HTMLElement>(
        'button:not(:disabled), input:not(:disabled), a[href], select:not(:disabled), [tabindex="0"]',
      ),
    ].filter((el) => el.tabIndex >= 0 && el.getClientRects().length)
    const first = controls[0]
    const last = controls.at(-1)
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault()
      last?.focus()
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault()
      first?.focus()
    }
  }

  function openRoute(path: string) {
    closeMobileSidebar()
    navigateToRoute(path)
  }

  let detailsDockedPanelEl: HTMLDivElement | undefined
  let detailsDockedButtonEl: HTMLButtonElement | undefined
  let userProfilePanelEl: HTMLDivElement | undefined
  let userProfileTriggerEl: HTMLElement | undefined

  createEffect(() => {
    if (!userProfileOpen()) return
    const onPointerDown = (e: PointerEvent) => {
      const t = e.target as Node
      if (userProfilePanelEl?.contains(t)) return
      if (userProfileTriggerEl?.contains(t)) return
      setUserProfileOpen(false)
    }
    document.addEventListener("pointerdown", onPointerDown, true)
    onCleanup(() => document.removeEventListener("pointerdown", onPointerDown, true))
  })

  const [creatingFolder, setCreatingFolder] = createSignal(false)
  const [movingChatId, setMovingChatId] = createSignal<string | null>(null)
  const [sharingChat, setSharingChat] = createSignal<{ id: string; title: string; managing: boolean }>()
  const [revealedFolder, setRevealedFolder] = createSignal<{ id: string }>()
  let folderTrigger: HTMLButtonElement | undefined
  let renameTrigger: HTMLButtonElement | undefined

  function revealFolder(id: string | null) {
    setSessionQuery("")
    setActiveFolderFilter(null)
    if (!sessionsListExpanded()) toggleSessionsListExpanded()
    setRevealedFolder({ id: id ?? "ungrouped" })
  }

  function restoreFocus(id?: string) {
    queueMicrotask(() => {
      const trigger = id ? document.getElementById(id) : null
      const target = trigger?.getClientRects().length ? trigger : folderTrigger
      target?.focus()
    })
  }

  const [renamingFolderId, setRenamingFolderId] = createSignal<string | null>(null)

  return (
    <>
      <Show when={mobileSidebarOpen()}>
        <div class="webui-sidebar-scrim" aria-hidden="true" onClick={closeMobileSidebar} />
      </Show>
      <aside
        ref={sidebarEl}
        id={WEBUI_SIDEBAR_ID}
        class="webui-sidebar"
        classList={{
          "webui-sidebar-rail": sidebarCollapsed(),
          "webui-sidebar-open": mobileSidebarOpen(),
        }}
        role={mobileSidebarOpen() ? "dialog" : undefined}
        aria-modal={mobileSidebarOpen() ? true : undefined}
        aria-label="Sidebar"
        onKeyDown={handleDrawerKey}
      >
        <button
          type="button"
          ref={toggleButton}
          class="webui-sidebar-toggle-tab"
          aria-label={toggleLabel()}
          title={toggleLabel()}
          aria-expanded={!sidebarCollapsed()}
          aria-controls={WEBUI_SIDEBAR_ID}
          data-testid={sidebarCollapsed() ? "open-sidebar-button" : "close-sidebar-button"}
          onClick={toggleSidebarCollapsed}
        >
          <SidebarToggleIcon />
        </button>
        <Show when={sidebarCollapsed()}>
          <div class="webui-sidebar-rail-body">
            <button
              type="button"
              class="webui-sidebar-mark-button"
              aria-label="Open chat sidebar"
              title="Expand sidebar"
              aria-expanded={false}
              aria-controls={WEBUI_SIDEBAR_ID}
              onClick={() => {
                toggleSidebarCollapsed()
                toggleButton?.focus()
              }}
            >
              <SidebarLogoMark src={sidebarLogoCollapsedSrc} decorative size="collapsed" />
            </button>
            <nav class="webui-sidebar-rail-nav" aria-label="Main navigation">
              <button
                type="button"
                aria-label="Start a new chat"
                class="webui-sidebar-link webui-sidebar-new"
                disabled={health().state !== "ok"}
                onClick={onChatsTabClick}
              >
                <SolarChatRoundLine class="h-5 w-5 shrink-0" />
              </button>
              <For each={extensionSidebarLinks()}>
                {(link) => (
                  <button
                    type="button"
                    aria-label={`Open the ${link.label}`}
                    title={link.label}
                    data-testid={`open-${link.id}-button`}
                    class="webui-sidebar-link"
                    onClick={() => openRoute(link.path)}
                  >
                    <link.Icon class="h-5 w-5 shrink-0" />
                  </button>
                )}
              </For>
            </nav>
            <div class="min-h-0 flex-1" aria-hidden="true" />
            <Show when={enterprise}>
              {(e) => (
                <div class="relative flex items-center justify-center">
                  <Show when={userProfileOpen()}>
                    <div
                      ref={(el) => {
                        userProfilePanelEl = el ?? undefined
                      }}
                      class="absolute bottom-full left-0 z-[60] mb-1 w-60 overflow-hidden rounded-[var(--webui-user-bubble-radius)] bg-[var(--webui-user-msg-bg)] type-body text-foreground shadow-sm"
                      role="dialog"
                      aria-modal="false"
                      aria-label="Profile and settings"
                      onClick={(ev) => ev.stopPropagation()}
                    >
                      <div class="max-h-[min(22rem,70vh)] min-h-0 overflow-y-auto overflow-x-hidden">
                        <UserProfilePanel user={e().state.user} onClose={() => setUserProfileOpen(false)} />
                      </div>
                    </div>
                  </Show>
                  <button
                    ref={(el) => {
                      userProfileTriggerEl = el ?? undefined
                    }}
                    type="button"
                    class="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-border bg-[color:var(--webui-profile-avatar-bg)] type-label-sm text-[color:var(--webui-profile-avatar-fg)] transition-colors hover:bg-[color:var(--webui-profile-avatar-bg-hover)]"
                    classList={{ "ring-2 ring-[color:var(--webui-profile-ring)]": userProfileOpen() }}
                    aria-label="Profile and settings"
                    aria-expanded={userProfileOpen()}
                    title={e().state.user.displayName || e().state.user.email}
                    onClick={() => {
                      setUserProfileOpen((v) => !v)
                      setDetailsPopoverOpen(false)
                    }}
                  >
                    {userInitials(e().state.user.displayName, e().state.user.email)}
                  </button>
                </div>
              )}
            </Show>
          </div>
        </Show>
        <Show when={!sidebarCollapsed()}>
          <div class="flex min-h-0 flex-1 flex-col">
            <div class="webui-sidebar-top">
              <div class="webui-sidebar-brand-row">
                <SidebarBrand source={sidebarBrand} />
              </div>
              <nav class="webui-sidebar-nav" aria-label="Main navigation">
                <button
                  type="button"
                  class="webui-sidebar-link webui-sidebar-new"
                  disabled={health().state !== "ok"}
                  onClick={onChatsTabClick}
                >
                  <SolarChatRoundLine class="h-5 w-5 shrink-0" />
                  <span class="type-label-sm">New chat</span>
                </button>
                <For each={extensionSidebarLinks()}>
                  {(link) => (
                    <button
                      type="button"
                      aria-label={`Open the ${link.label}`}
                      data-testid={`open-${link.id}-nav`}
                      class="webui-sidebar-link"
                      onClick={() => openRoute(link.path)}
                    >
                      <link.Icon class="h-5 w-5 shrink-0" />
                      <span class="min-w-0 truncate type-label-sm">{link.label}</span>
                    </button>
                  )}
                </For>
              </nav>
            </div>
            <div class="flex min-h-0 min-w-0 flex-1 flex-col">
              <div class="webui-sidebar-library">
                <Show
                  when={health().state === "ok"}
                  fallback={
                    <div class="px-2 py-3 type-body-sm text-subtle-foreground">
                      {health().state === "loading" ? "Connecting…" : "Start the Ellmgate server to load chats."}
                    </div>
                  }
                >
                  <div class="flex min-h-0 flex-1 flex-col gap-1">
                    <div class="webui-folder-toolbar">
                      <button
                        type="button"
                        id="webui-sessions-section-toggle"
                        class="webui-sidebar-section-title"
                        aria-expanded={sessionsListExpanded()}
                        aria-controls="webui-sessions-list"
                        onClick={() => toggleSessionsListExpanded()}
                      >
                        <span>Sessions</span>
                        <span
                          class="inline-flex text-muted-foreground transition-transform duration-200"
                          classList={{ "rotate-[-90deg]": !sessionsListExpanded() }}
                          aria-hidden="true"
                        >
                          <SolarAltArrowDown />
                        </span>
                      </button>
                      <button
                        type="button"
                        ref={folderTrigger}
                        class="webui-new-folder-action"
                        aria-haspopup="dialog"
                        onClick={() => setCreatingFolder(true)}
                      >
                        <SolarFolder2 aria-hidden="true" />
                        <span>New folder</span>
                      </button>
                    </div>
                    <Show when={sessionsListExpanded()}>
                      <Show when={(sessionListSafe()?.length ?? 0) > 0 || chat.foldersList().length > 0}>
                        <input
                          type="search"
                          value={sessionQuery()}
                          onInput={(e) => setSessionQuery(e.currentTarget.value)}
                          placeholder="Search chats and folders"
                          aria-label="Search chats and folders"
                          class="webui-sidebar-search"
                        />
                      </Show>
                      <Show when={chat.foldersList().length > 0}>
                        <div class="mb-1 flex shrink-0 items-center gap-1">
                          <select
                            class="webui-sidebar-search min-w-0 flex-1"
                            aria-label="Filter chats by folder"
                            value={activeFolderFilter() ?? ""}
                            onChange={(event) => setActiveFolderFilter(event.currentTarget.value || null)}
                          >
                            <option value="">All folders</option>
                            <option value="ungrouped">No folder</option>
                            <For each={chat.foldersList()}>
                              {(folder) => <option value={folder.id}>{folder.name}</option>}
                            </For>
                          </select>
                          <Show when={typeof activeFolderFilter() === "string" && activeFolderFilter() !== "ungrouped"}>
                            <button
                              type="button"
                              class="rounded px-1.5 py-0.5 text-[11px] leading-none text-subtle-foreground hover:text-foreground"
                              ref={renameTrigger}
                              onClick={() => setRenamingFolderId(activeFolderFilter() as string)}
                            >
                              Rename
                            </button>
                            <button
                              type="button"
                              class="rounded px-1.5 py-0.5 text-[11px] leading-none text-[color:var(--ellmgate-error)]"
                              onClick={() => {
                                const id = activeFolderFilter() as string
                                if (
                                  window.confirm(
                                    `Delete folder “${folderNameById(id)}”? Chats inside are kept (un-filed).`,
                                  )
                                ) {
                                  setActiveFolderFilter(null)
                                  void chat.deleteFolder(id)
                                }
                              }}
                            >
                              Delete
                            </button>
                          </Show>
                        </div>
                      </Show>
                      <div
                        id="webui-sessions-list"
                        role="region"
                        aria-labelledby="webui-sessions-section-toggle"
                        class="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto overflow-x-hidden"
                      >
                        <Show when={chat.sessions.state === "errored"}>
                          <p class="px-2 py-2 type-body-sm text-muted-foreground">Could not load sessions.</p>
                        </Show>
                        <Show when={chat.sessions.state !== "errored"}>
                          <Show
                            when={(chat.sessions.loading && !sessionListSafe()) || chat.sessions.state === "unresolved"}
                            fallback={
                              <Show
                                when={visibleFolderIds().length === 0}
                                fallback={
                                  <For each={visibleFolderIds()}>
                                    {(folderId) => (
                                      <SessionFolderGroup
                                        name={
                                          chat.foldersList().length
                                            ? folderId === "ungrouped"
                                              ? "No folder"
                                              : folderNameById(folderId)
                                            : undefined
                                        }
                                        filter={sessionQuery().trim() || activeFolderFilter() || ""}
                                        reveal={revealedFolder()?.id === folderId ? revealedFolder() : undefined}
                                      >
                                        <For
                                          each={groupedSessions().get(folderId)}
                                          fallback={<p class="webui-folder-empty">No chats in this folder</p>}
                                        >
                                          {(s) => (
                                            <SessionRow
                                              onSelect={closeMobileSidebar}
                                              s={s}
                                              chat={chat}
                                              health={health}
                                              openRowMenuId={openRowMenuId}
                                              setOpenRowMenuId={setOpenRowMenuId}
                                              renamingSessionId={renamingSessionId}
                                              renameDraft={renameDraft}
                                              setRenameDraft={setRenameDraft}
                                              startRename={startRename}
                                              commitRename={commitRename}
                                              cancelRename={cancelRename}
                                              onMoveToFolder={setMovingChatId}
                                              onShare={() =>
                                                setSharingChat({
                                                  id: s.id,
                                                  title: s.title,
                                                  managing: chat.sessionShared(s.id),
                                                })
                                              }
                                              rowMenuItemClass={rowMenuItemClass}
                                            />
                                          )}
                                        </For>
                                      </SessionFolderGroup>
                                    )}
                                  </For>
                                }
                              >
                                <p class="px-2 py-2 type-body-sm text-subtle-foreground">
                                  {sessionQuery().trim()
                                    ? "No matching chats or folders"
                                    : activeFolderFilter()
                                      ? "No chats in this folder"
                                      : "No sessions yet"}
                                </p>
                              </Show>
                            }
                          >
                            <p class="px-2 py-2 type-body-sm text-subtle-foreground">Loading…</p>
                          </Show>
                        </Show>
                        <Show when={archivedSessions().length > 0}>
                          <div class="mt-1 border-t border-border pt-1">
                            <button
                              type="button"
                              class="flex w-full items-center justify-between rounded-md px-2 py-1.5 text-11-regular text-subtle-foreground transition-colors hover:bg-[color:var(--webui-hover-subtle)]"
                              aria-expanded={archivedExpanded()}
                              onClick={() => setArchivedExpanded(!archivedExpanded())}
                            >
                              <span>Archived ({archivedSessions().length})</span>
                              <span
                                class="inline-flex transition-transform duration-200"
                                classList={{ "rotate-[-90deg]": !archivedExpanded() }}
                                aria-hidden="true"
                              >
                                <SolarAltArrowDown />
                              </span>
                            </button>
                            <Show when={archivedExpanded()}>
                              <For each={archivedSessions()}>
                                {(s) => (
                                  <div class="group flex w-full min-w-0 items-center gap-0.5 rounded-lg py-0.5 pl-1 pr-0.5 transition-colors hover:bg-[color:var(--webui-hover-subtle)]">
                                    <button
                                      type="button"
                                      class="min-w-0 w-full flex-1 truncate rounded-md px-2 py-2 text-left type-body-sm text-muted-foreground transition-colors hover:bg-[color:var(--webui-hover-faint)]"
                                      onClick={() => {
                                        chat.setSelectedSessionId(s.id)
                                        closeMobileSidebar()
                                      }}
                                    >
                                      {formatSessionTitleForDisplay(s.title)}
                                    </button>
                                    <button
                                      type="button"
                                      class="flex h-8 shrink-0 items-center justify-center rounded-md px-2 text-11-regular text-subtle-foreground opacity-0 transition-colors hover:bg-[color:var(--webui-hover-medium)] hover:text-foreground group-hover:opacity-100 group-focus-within:opacity-100 disabled:cursor-not-allowed disabled:opacity-40"
                                      aria-label={`Restore chat: ${formatSessionTitleForDisplay(s.title)}`}
                                      disabled={chat.sending() || health().state !== "ok"}
                                      onClick={(e) => {
                                        e.stopPropagation()
                                        void chat.archiveSession(s.id, false)
                                      }}
                                    >
                                      Restore
                                    </button>
                                  </div>
                                )}
                              </For>
                            </Show>
                          </div>
                        </Show>
                      </div>
                    </Show>
                  </div>
                </Show>
              </div>
              <Show when={enterprise}>
                {(e) => (
                  <div class="webui-sidebar-footer">
                    <Show when={userProfileOpen()}>
                      <WebuiDetailsDockedPanel
                        ref={(el) => {
                          userProfilePanelEl = el ?? undefined
                        }}
                        onMouseLeave={(ev) => {
                          const to = ev.relatedTarget as Node | null
                          if (to && userProfilePanelEl?.contains(to)) return
                        }}
                        wide
                        noPad
                      >
                        <UserProfilePanel user={e().state.user} onClose={() => setUserProfileOpen(false)} />
                      </WebuiDetailsDockedPanel>
                    </Show>
                    <div class="flex min-w-0 items-center">
                      <button
                        ref={(el) => {
                          userProfileTriggerEl = el ?? undefined
                        }}
                        type="button"
                        class="flex w-full min-w-0 items-center gap-2 rounded-lg py-1 pl-0.5 pr-1.5 text-left transition-colors hover:bg-[color:var(--webui-hover-subtle)]"
                        classList={{ "ring-2 ring-[color:var(--webui-profile-ring)]": userProfileOpen() }}
                        aria-label="Profile and settings"
                        aria-expanded={userProfileOpen()}
                        title={e().state.user.displayName || e().state.user.email}
                        onClick={() => {
                          setUserProfileOpen((v) => !v)
                        }}
                      >
                        <span class="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-border bg-[color:var(--webui-profile-avatar-bg)] type-label-sm text-[color:var(--webui-profile-avatar-fg)]">
                          {userInitials(e().state.user.displayName, e().state.user.email)}
                        </span>
                        <span class="min-w-0 flex-1 truncate type-label-sm text-foreground">
                          {e().state.user.displayName.trim() || e().state.user.email}
                        </span>
                      </button>
                    </div>
                  </div>
                )}
              </Show>
              <Show when={!enterprise}>
                <div class="webui-sidebar-footer">
                  <Show when={detailsPopoverOpen()}>
                    <WebuiDetailsDockedPanel
                      ref={(el) => {
                        detailsDockedPanelEl = el ?? undefined
                      }}
                      onMouseLeave={(ev) => detailsLeavePanel(ev, detailsDockedButtonEl, setDetailsPopoverOpen)}
                    >
                      <SidebarDetailsPanelContent serverUrl={serverUrl} enterprise={enterprise} outerRole="region" />
                    </WebuiDetailsDockedPanel>
                  </Show>
                  <div class="flex items-center justify-end">
                    <button
                      ref={(el) => {
                        detailsDockedButtonEl = el ?? undefined
                      }}
                      type="button"
                      class="flex items-center gap-2 rounded-lg px-2 py-1.5 text-muted-foreground transition-colors hover:bg-[color:var(--webui-hover-subtle)] hover:text-foreground"
                      classList={{
                        "bg-[color:var(--webui-selected-surface)] text-foreground": detailsPopoverOpen(),
                      }}
                      aria-label="Details"
                      aria-expanded={detailsPopoverOpen()}
                      onMouseEnter={() => {
                        if (webuiPrefersHover()) setDetailsPopoverOpen(true)
                      }}
                      onMouseLeave={(ev) => detailsLeaveButton(ev, detailsDockedPanelEl, setDetailsPopoverOpen)}
                      onClick={(event) => {
                        if (event.detail === 0) setDetailsPopoverOpen((open) => !open)
                        else toggleDetailsIfNoHover(detailsPopoverOpen, setDetailsPopoverOpen)
                      }}
                    >
                      <SolarInfoCircle class="h-5 w-5 shrink-0" />
                      <span class="type-label-sm">Details</span>
                    </button>
                  </div>
                </div>
              </Show>
            </div>
          </div>
        </Show>
      </aside>
      <Show when={sharingChat()} keyed>
        {(session) => (
          <ShareDialog
            sessionTitle={formatSessionTitleForDisplay(session.title)}
            origin={window.location.origin}
            shared={session.managing}
            onClose={() => {
              setSharingChat(undefined)
              restoreFocus(`webui-chat-actions-${session.id}`)
            }}
            loadAudience={(query) => chat.loadShareAudience(query)}
            share={(request) => chat.shareSession(session.id, request)}
            loadAccess={() => chat.loadShareAccess(session.id)}
            updateAccess={(request) => chat.updateShareAccess(session.id, request)}
            unshare={() => chat.unshareSession(session.id)}
          />
        )}
      </Show>
      <Show when={creatingFolder()}>
        <NewFolderDialog
          onCreate={async (name) => {
            const id = await chat.createFolder(name)
            if (id) revealFolder(id)
            return !!id
          }}
          onClose={() => {
            setCreatingFolder(false)
            restoreFocus()
          }}
        />
      </Show>
      <Show when={movingChatId()}>
        {(id) => (
          <NewFolderDialog
            move={{
              current: chat.folderIdOf(id()),
              folders: chat.foldersList,
              create: chat.createFolder,
              apply: async (folderId) => {
                const ok = await chat.setSessionFolder(id(), folderId)
                if (ok) revealFolder(folderId)
                return ok
              },
            }}
            onClose={() => {
              const trigger = `webui-chat-actions-${id()}`
              setMovingChatId(null)
              restoreFocus(trigger)
            }}
          />
        )}
      </Show>
      <Show when={renamingFolderId()}>
        {(id) => (
          <NewFolderDialog
            title="Rename folder"
            submitLabel="Rename"
            initialName={folderNameById(id())}
            onCreate={(name) => chat.renameFolder(id(), name)}
            onClose={() => {
              setRenamingFolderId(null)
              queueMicrotask(() => renameTrigger?.focus())
            }}
          />
        )}
      </Show>
    </>
  )
}
