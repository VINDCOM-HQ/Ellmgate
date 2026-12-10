import { For, Show, createEffect, createSignal, onCleanup, type Accessor } from "solid-js"
import type { useGatewayChat } from "@/hooks/use-gateway-chat"
import { formatSessionTitleForDisplay } from "@/utils/session-title"
import {
  WebuiDetailsDockedPanel,
  detailsLeaveButton,
  detailsLeavePanel,
  toggleDetailsIfNoHover,
  webuiPrefersHover,
} from "@/components/details-hover-anchor"
import {
  SolarAltArrowDown,
  SolarChatRoundLine,
  SolarInfoCircle,
  SolarSidebarClose,
  SolarSidebarOpen,
} from "@/components/solar-linear-icons"
import { SIDEBAR_TOGGLE_BTN_CLASS, WEBUI_SIDEBAR_ID, userInitials, type WebuiHealth } from "@/app-helpers"
import { SidebarLogoMark } from "@/components/sidebar-logo-mark"
import { SidebarBrand } from "@/components/sidebar-brand"
import type { SidebarBrandSource } from "@/components/sidebar-brand-source"
import { SidebarDetailsPanelContent, UserProfilePanel } from "@/components/sidebar-detail-panels"
import { SessionRow } from "@/components/session-row"
import { NewFolderDialog } from "@/components/new-folder-dialog"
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
    filteredSessions,
    archivedSessions,
    archivedExpanded,
    setArchivedExpanded,
    activeFolderFilter,
    setActiveFolderFilter,
    folderNameById,
    createFolderFor,
    renamingSessionId,
    renameDraft,
    setRenameDraft,
    startRename,
    commitRename,
    cancelRename,
  } = props.sessions
  const {
    sidebarCollapsed,
    detailsPopoverOpen,
    setDetailsPopoverOpen,
    userProfileOpen,
    setUserProfileOpen,
    sessionsListExpanded,
    toggleSessionsListExpanded,
    toggleSidebarCollapsed,
    onChatsTabClick,
  } = props.layout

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

  const [renamingFolderId, setRenamingFolderId] = createSignal<string | null>(null)

  return (
    <>
      <aside
        id={WEBUI_SIDEBAR_ID}
        class="flex h-full min-h-0 shrink-0 flex-col overflow-visible border-r-2 border-border bg-card transition-[width] duration-200 ease-out"
        classList={{
          "w-64": !sidebarCollapsed(),
          "w-14": sidebarCollapsed(),
          "group/sidebar": sidebarCollapsed(),
        }}
        aria-label="Sidebar"
      >
        <Show when={sidebarCollapsed()}>
          <div class="flex min-h-0 flex-1 flex-col items-center gap-2 p-2">
            <button
              type="button"
              class={`${SIDEBAR_TOGGLE_BTN_CLASS} relative group-hover/sidebar:text-foreground`}
              aria-label="Open sidebar"
              aria-expanded={!sidebarCollapsed()}
              aria-controls={WEBUI_SIDEBAR_ID}
              data-testid="open-sidebar-button"
              onClick={toggleSidebarCollapsed}
            >
              <span class="absolute inset-0 flex items-center justify-center transition-opacity duration-150 group-hover/sidebar:opacity-0">
                <SidebarLogoMark src={sidebarLogoCollapsedSrc} decorative size="collapsed" />
              </span>
              <span class="absolute inset-0 flex items-center justify-center opacity-0 transition-opacity duration-150 group-hover/sidebar:opacity-100">
                <SolarSidebarOpen />
              </span>
            </button>
            <div class="flex w-full flex-col gap-1" role="tablist" aria-label="Sidebar section">
              <button
                type="button"
                role="tab"
                aria-label="Start a new chat"
                aria-selected={true}
                class="flex h-9 w-9 items-center justify-center self-center rounded-lg text-muted-foreground transition-colors hover:bg-[color:var(--webui-hover-subtle)] hover:text-foreground bg-[color:var(--webui-selected-surface)] text-foreground"
                onClick={onChatsTabClick}
              >
                <SolarChatRoundLine class="h-5 w-5 shrink-0" />
              </button>
              <For each={extensionSidebarLinks()}>
                {(link) => (
                  <button
                    type="button"
                    role="tab"
                    aria-selected={false}
                    aria-label={`Open the ${link.label}`}
                    title={link.label}
                    data-testid={`open-${link.id}-button`}
                    class="flex h-9 w-9 items-center justify-center self-center rounded-lg text-muted-foreground transition-colors hover:bg-[color:var(--webui-hover-subtle)] hover:text-foreground"
                    onClick={() => navigateToRoute(link.path)}
                  >
                    <link.Icon class="h-5 w-5 shrink-0" />
                  </button>
                )}
              </For>
            </div>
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
            <div class="flex shrink-0 flex-col gap-2 p-2">
              <div class="flex items-center justify-between gap-2 px-2 py-1.5">
                <SidebarBrand source={sidebarBrand} />
                <button
                  type="button"
                  class={SIDEBAR_TOGGLE_BTN_CLASS}
                  aria-label="Close sidebar"
                  aria-expanded={!sidebarCollapsed()}
                  aria-controls={WEBUI_SIDEBAR_ID}
                  data-testid="close-sidebar-button"
                  onClick={toggleSidebarCollapsed}
                >
                  <SolarSidebarClose />
                </button>
              </div>
              <div class="flex flex-col gap-2 px-1" role="tablist" aria-label="Sidebar section">
                <button
                  type="button"
                  role="tab"
                  aria-selected={true}
                  class="flex w-full items-center justify-start gap-2 rounded-lg px-2 py-2 text-muted-foreground transition-colors hover:bg-[color:var(--webui-hover-subtle)] hover:text-foreground bg-[color:var(--webui-selected-surface)] text-foreground"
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
                      class="flex w-full min-w-0 items-center justify-start gap-2 rounded-lg px-2 py-2 text-muted-foreground transition-colors hover:bg-[color:var(--webui-hover-subtle)] hover:text-foreground"
                      onClick={() => navigateToRoute(link.path)}
                    >
                      <link.Icon class="h-5 w-5 shrink-0" />
                      <span class="min-w-0 truncate type-label-sm">{link.label}</span>
                    </button>
                  )}
                </For>
              </div>
            </div>
            <div class="flex min-h-0 min-w-0 flex-1 flex-col">
              <div class="flex min-h-0 flex-1 flex-col gap-0 overflow-y-auto overflow-x-hidden px-2 pb-2">
                <Show
                  when={health().state === "ok"}
                  fallback={
                    <div class="px-2 py-3 type-body-sm text-subtle-foreground">
                      {health().state === "loading" ? "Connecting…" : "Start the Ellmgate server to load chats."}
                    </div>
                  }
                >
                  <div class="flex min-h-0 flex-1 flex-col gap-1">
                    <button
                      type="button"
                      id="webui-sessions-section-toggle"
                      class="flex w-full shrink-0 items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left text-11-medium uppercase tracking-wide text-subtle-foreground transition-colors hover:bg-[color:var(--webui-hover-subtle)] hover:text-foreground"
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
                    <Show when={sessionsListExpanded()}>
                      <Show when={(sessionListSafe()?.length ?? 0) > 0}>
                        <input
                          type="search"
                          value={sessionQuery()}
                          onInput={(e) => setSessionQuery(e.currentTarget.value)}
                          placeholder="Search chats…"
                          aria-label="Search chats"
                          class="mb-1 w-full shrink-0 rounded-lg border border-border bg-transparent px-2.5 py-1.5 type-body-sm text-foreground outline-none placeholder:text-subtle-foreground"
                        />
                      </Show>
                      <Show when={chat.foldersList().length > 0}>
                        <div class="mb-1 flex shrink-0 flex-wrap items-center gap-1">
                          <button
                            type="button"
                            class="rounded-full border px-2 py-0.5 text-[11px] leading-none transition-colors"
                            classList={{
                              "border-amber-400/60 bg-amber-400/15 text-foreground":
                                activeFolderFilter() === "ungrouped",
                              "border-border text-muted-foreground hover:text-foreground":
                                activeFolderFilter() !== "ungrouped",
                            }}
                            onClick={() =>
                              setActiveFolderFilter(activeFolderFilter() === "ungrouped" ? null : "ungrouped")
                            }
                          >
                            Ungrouped
                          </button>
                          <For each={chat.foldersList()}>
                            {(f) => (
                              <button
                                type="button"
                                class="rounded-full border px-2 py-0.5 text-[11px] leading-none transition-colors"
                                classList={{
                                  "border-amber-400/60 bg-amber-400/15 text-foreground": activeFolderFilter() === f.id,
                                  "border-border text-muted-foreground hover:text-foreground":
                                    activeFolderFilter() !== f.id,
                                }}
                                aria-pressed={activeFolderFilter() === f.id}
                                onClick={() => setActiveFolderFilter(activeFolderFilter() === f.id ? null : f.id)}
                              >
                                📁 {f.name}
                              </button>
                            )}
                          </For>
                          <Show when={typeof activeFolderFilter() === "string" && activeFolderFilter() !== "ungrouped"}>
                            <button
                              type="button"
                              class="rounded px-1.5 py-0.5 text-[11px] leading-none text-subtle-foreground hover:text-foreground"
                              onClick={() => setRenamingFolderId(activeFolderFilter() as string)}
                            >
                              Rename
                            </button>
                            <button
                              type="button"
                              class="rounded px-1.5 py-0.5 text-[11px] leading-none text-red-500 hover:text-red-400"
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
                            when={chat.sessions.loading || chat.sessions.state === "unresolved"}
                            fallback={
                              <Show
                                when={(filteredSessions()?.length ?? 0) === 0}
                                fallback={
                                  <For each={filteredSessions() ?? []}>
                                    {(s) => (
                                      <SessionRow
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
                                        activeFolderFilter={activeFolderFilter}
                                        setActiveFolderFilter={setActiveFolderFilter}
                                        folderNameById={folderNameById}
                                        createFolderFor={createFolderFor}
                                        rowMenuItemClass={rowMenuItemClass}
                                      />
                                    )}
                                  </For>
                                }
                              >
                                <p class="px-2 py-2 type-body-sm text-subtle-foreground">
                                  {sessionQuery().trim() && (sessionListSafe()?.length ?? 0) > 0
                                    ? "No matching chats"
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
                                      onClick={() => chat.setSelectedSessionId(s.id)}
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
                  <div class="relative shrink-0 border-t border-border px-2 py-2.5">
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
                <div class="relative shrink-0 border-t border-border px-2 py-2.5">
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
                      onClick={() => {
                        toggleDetailsIfNoHover(detailsPopoverOpen, setDetailsPopoverOpen)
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
      <Show when={renamingFolderId()}>
        {(id) => (
          <NewFolderDialog
            title="Rename folder"
            submitLabel="Rename"
            initialName={folderNameById(id())}
            onCreate={(name) => void chat.renameFolder(id(), name)}
            onClose={() => setRenamingFolderId(null)}
          />
        )}
      </Show>
    </>
  )
}
