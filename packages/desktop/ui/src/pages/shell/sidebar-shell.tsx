import { createMemo, Show, type Accessor, type JSX } from "solid-js"
import { Button } from "@ellmgate-ai/ui/controls/button"
import { GlyphButton } from "@ellmgate-ai/ui/controls/glyph-button"
import { Icon } from "@ellmgate-ai/ui/display/icon"
import { DropdownMenu } from "@ellmgate-ai/ui/overlays/dropdown-menu"
import { ShortcutTip, Tooltip } from "@ellmgate-ai/ui/overlays/tooltip"
import { Mark } from "@ellmgate-ai/ui/brand/logo"
import { useWorkbench, type LocalProject } from "@/context/workbench/workbench"
import { useLocale } from "@/context/locale/locale"
import { useEnterpriseConfig } from "@/context/enterprise-config"
import { type DragEvent } from "@thisbeyond/solid-dnd"
import type { AgentSession } from "@ellmgate-ai/sdk"
import { SidebarChatsPanel } from "./sidebar-chats"
import type { SidebarPins } from "./sidebar-pins"
import { SidebarProjectsPanel } from "./sidebar-projects"
import { requestSignOut, useSignedInUser } from "./signed-in-user"

type SidebarTabId = "chats" | "projects"

export type SidebarContentProps = {
  mobile?: boolean
  opened: Accessor<boolean>
  aimMove: (event: MouseEvent) => void
  projects: Accessor<LocalProject[]>
  pins: SidebarPins
  handleDragStart: (event: unknown) => void
  handleDragEnd: () => void
  handleDragOver: (event: DragEvent) => void
  onNewChat: () => void
  onOpenProject: () => void
  onSelectProject: (worktree: string) => void
  onNewProjectChat: (worktree: string) => void
  onCloseProject: (worktree: string) => void
  onEditProject: (project: LocalProject) => void
  homedir: Accessor<string | undefined>
  currentProject: Accessor<string | undefined>
  settingsLabel: Accessor<string>
  settingsKeybind: Accessor<string | undefined>
  onOpenSettings: () => void
  sidebarHovering: Accessor<boolean>
  nav: Accessor<HTMLElement | undefined>
  hoverSession: Accessor<string | undefined>
  setHoverSession: (id: string | undefined) => void
  clearHoverProjectSoon: () => void
  prefetchSession: (session: AgentSession, priority?: "high" | "low") => void
  archiveSession: (session: AgentSession) => Promise<void>
  deleteSession: (session: AgentSession) => void
}

function SidebarTab(props: { tab: SidebarTabId; label: string }) {
  const bench = useWorkbench()
  const selected = () => bench.sidebar.tab() === props.tab
  return (
    <button
      data-slot="sidebar-tab"
      class="type-label flex-1 rounded-md px-3 py-1.5"
      classList={{
        "bg-frame-active text-foreground": selected(),
        "text-frame-muted hover:bg-frame-hover hover:text-foreground": !selected(),
      }}
      type="button"
      aria-pressed={selected()}
      onClick={() => bench.sidebar.setTab(props.tab)}
    >
      {props.label}
    </button>
  )
}

export const SidebarContent = (props: SidebarContentProps): JSX.Element => {
  const bench = useWorkbench()
  const i18n = useLocale()
  const enterprise = useEnterpriseConfig()
  const sidebarExpanded = createMemo(() => !!props.mobile || props.opened())
  const account = useSignedInUser(() => enterprise?.state.user)
  const signedInUser = account.user
  const userInitials = account.initials

  return (
    <div class="flex size-full flex-col overflow-hidden bg-frame text-frame-foreground" onMouseMove={props.aimMove}>
      <div class="flex shrink-0 items-center justify-between px-3 py-2.5">
        <Mark class="size-6" />
        <Show when={!props.mobile}>
          <ShortcutTip placement="right" label={i18n.t("nav.toggle")} shortcut="Mod+B">
            <GlyphButton
              glyph="layout-left"
              look="quiet"
              size="md"
              onClick={bench.sidebar.toggle}
              aria-label={i18n.t("nav.toggle")}
            />
          </ShortcutTip>
        </Show>
      </div>

      <div class="shrink-0 px-3 pt-3 pb-2">
        <Button look="filled" size="md" leadingIcon="plus-small" class="w-full justify-center" onClick={props.onNewChat}>
          {i18n.t("nav.chats.start")}
        </Button>
      </div>

      <div class="flex shrink-0 items-center gap-1 px-3 pb-2">
        <SidebarTab tab="chats" label={i18n.t("nav.tab.chats")} />
        <SidebarTab tab="projects" label={i18n.t("nav.tab.projects")} />
        <Show when={bench.sidebar.tab() === "projects"}>
          <Tooltip content={i18n.t("run.project.pick")} placement={props.mobile ? "bottom" : "right"}>
            <GlyphButton
              glyph="folder-add-left"
              look="quiet"
              size="md"
              class="shrink-0"
              aria-label={i18n.t("run.project.pick")}
              onClick={props.onOpenProject}
            />
          </Tooltip>
        </Show>
      </div>

      <div class="flex-1 min-h-0 overflow-hidden">
        <Show when={bench.sidebar.tab() === "chats"}>
          <SidebarChatsPanel
            projects={props.projects}
            pins={props.pins}
            mobile={props.mobile}
            sidebarExpanded={sidebarExpanded}
            sidebarHovering={props.sidebarHovering}
            nav={props.nav}
            hoverSession={props.hoverSession}
            setHoverSession={props.setHoverSession}
            clearHoverProjectSoon={props.clearHoverProjectSoon}
            prefetchSession={props.prefetchSession}
            archiveSession={props.archiveSession}
            deleteSession={props.deleteSession}
          />
        </Show>
        <Show when={bench.sidebar.tab() === "projects"}>
          <SidebarProjectsPanel
            projects={props.projects}
            pins={props.pins}
            handleDragStart={props.handleDragStart}
            handleDragEnd={props.handleDragEnd}
            handleDragOver={props.handleDragOver}
            onSelectProject={props.onSelectProject}
            onNewProjectChat={props.onNewProjectChat}
            onCloseProject={props.onCloseProject}
            onEditProject={props.onEditProject}
            homedir={props.homedir}
            currentProject={props.currentProject}
            showProjectChats={props.mobile ? bench.mobileSidebar.opened() : sidebarExpanded()}
            archiveSession={props.archiveSession}
          />
        </Show>
      </div>

      <div class="shrink-0 flex items-center gap-1 px-3 py-2 border-t border-frame-border">
        <ShortcutTip
          placement={props.mobile ? "top" : "right"}
          label={props.settingsLabel()}
          shortcut={props.settingsKeybind() ?? ""}
        >
          <GlyphButton
            glyph="settings-gear"
            look="quiet"
            size="md"
            onClick={props.onOpenSettings}
            aria-label={props.settingsLabel()}
          />
        </ShortcutTip>
        <div class="ml-auto min-w-0">
          <DropdownMenu placement={props.mobile ? "top-end" : "right-end"}>
            <DropdownMenu.Trigger
              class="flex min-w-0 items-center gap-2 rounded-lg px-1.5 py-1 transition-colors hover:bg-frame-hover"
              aria-label={i18n.t("nav.account")}
            >
              <Show
                when={userInitials()}
                fallback={
                  <span class="flex size-7 shrink-0 items-center justify-center rounded-full bg-card text-muted-foreground">
                    <Icon name="arrow-right" />
                  </span>
                }
              >
                <span class="flex size-7 shrink-0 items-center justify-center rounded-full bg-card type-label-sm text-foreground">
                  {userInitials()}
                </span>
              </Show>
              <Show when={sidebarExpanded() && signedInUser()?.displayName}>
                <span class="max-w-24 truncate type-body-sm text-frame-muted">{signedInUser()!.displayName}</span>
              </Show>
            </DropdownMenu.Trigger>
            <DropdownMenu.Portal>
              <DropdownMenu.Content class="min-w-52">
                <Show when={signedInUser()}>
                  {(user) => (
                    <div class="border-b border-border px-3 pb-2 pt-1.5">
                      <Show when={user().displayName}>
                        <p class="truncate type-label-sm text-foreground">{user().displayName}</p>
                      </Show>
                      <Show when={user().email}>
                        <p class="truncate type-body-sm text-muted-foreground">{user().email}</p>
                      </Show>
                    </div>
                  )}
                </Show>
                <DropdownMenu.Item onSelect={requestSignOut}>
                  <Icon name="arrow-right" class="mr-2 h-4 w-4" />
                  {i18n.t("nav.signOut")}
                </DropdownMenu.Item>
              </DropdownMenu.Content>
            </DropdownMenu.Portal>
          </DropdownMenu>
        </div>
      </div>
    </div>
  )
}
