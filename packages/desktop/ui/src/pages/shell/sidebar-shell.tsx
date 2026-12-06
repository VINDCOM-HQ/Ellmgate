import { createMemo, Show, type Accessor, type JSX } from "solid-js"
import { GlyphButton } from "@ellmgate-ai/ui/controls/glyph-button"
import { Icon } from "@ellmgate-ai/ui/display/icon"
import { DropdownMenu } from "@ellmgate-ai/ui/overlays/dropdown-menu"
import { ShortcutTip } from "@ellmgate-ai/ui/overlays/tooltip"
import { Mark } from "@ellmgate-ai/ui/brand/logo"
import { useWorkbench, type LocalProject } from "@/context/workbench/workbench"
import { useLocale } from "@/context/locale/locale"
import { useEnterpriseConfig } from "@/context/enterprise-config"
import { type DragEvent } from "@thisbeyond/solid-dnd"
import type { AgentSession } from "@ellmgate-ai/sdk"
import { SidebarChatsPanel } from "./sidebar-chats"
import { SidebarProjectsPanel } from "./sidebar-projects"
import { requestSignOut, useSignedInUser } from "./signed-in-user"

type SidebarTabId = "chats" | "projects"

export type SidebarContentProps = {
  mobile?: boolean
  opened: Accessor<boolean>
  aimMove: (event: MouseEvent) => void
  projects: Accessor<LocalProject[]>
  handleDragStart: (event: unknown) => void
  handleDragEnd: () => void
  handleDragOver: (event: DragEvent) => void
  openProjectLabel: JSX.Element
  onOpenProject: () => void
  onSelectProject: (worktree: string) => void
  onCloseProject: (worktree: string) => void
  onEditProject: (project: LocalProject) => void
  homedir: Accessor<string | undefined>
  currentDir: Accessor<string>
  settingsLabel: Accessor<string>
  settingsKeybind: Accessor<string | undefined>
  onOpenSettings: () => void
  helpLabel: Accessor<string>
  onOpenHelp: () => void
  sidebarHovering: Accessor<boolean>
  nav: Accessor<HTMLElement | undefined>
  hoverSession: Accessor<string | undefined>
  setHoverSession: (id: string | undefined) => void
  clearHoverProjectSoon: () => void
  prefetchSession: (session: AgentSession, priority?: "high" | "low") => void
  archiveSession: (session: AgentSession) => Promise<void>
}

function SidebarTab(props: { tab: SidebarTabId; label: string }) {
  const bench = useWorkbench()
  const selected = () => bench.sidebar.tab() === props.tab
  return (
    <button
      class="type-label flex-1 rounded-md px-3 py-1.5 transition-colors"
      classList={{
        "bg-selected text-link": selected(),
        "text-muted-foreground hover:bg-hover hover:text-foreground": !selected(),
      }}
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
    <div class="flex size-full flex-col overflow-hidden bg-background" onMouseMove={props.aimMove}>
      <div class="flex shrink-0 items-center justify-between border-b border-border/40 px-3 py-2.5">
        <Mark class="size-6 opacity-70" />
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

      <div class="flex shrink-0 gap-1 px-3 pt-2 pb-1">
        <SidebarTab tab="chats" label={i18n.t("nav.tab.chats")} />
        <SidebarTab tab="projects" label={i18n.t("nav.tab.projects")} />
      </div>

      <div class="flex-1 min-h-0 overflow-hidden">
        <Show when={bench.sidebar.tab() === "chats"}>
          <SidebarChatsPanel
            projects={props.projects}
            mobile={props.mobile}
            sidebarExpanded={sidebarExpanded}
            sidebarHovering={props.sidebarHovering}
            nav={props.nav}
            hoverSession={props.hoverSession}
            setHoverSession={props.setHoverSession}
            clearHoverProjectSoon={props.clearHoverProjectSoon}
            prefetchSession={props.prefetchSession}
            archiveSession={props.archiveSession}
          />
        </Show>
        <Show when={bench.sidebar.tab() === "projects"}>
          <SidebarProjectsPanel
            projects={props.projects}
            handleDragStart={props.handleDragStart}
            handleDragEnd={props.handleDragEnd}
            handleDragOver={props.handleDragOver}
            onOpenProject={props.onOpenProject}
            openProjectLabel={props.openProjectLabel}
            onSelectProject={props.onSelectProject}
            onCloseProject={props.onCloseProject}
            onEditProject={props.onEditProject}
            homedir={props.homedir}
            currentDir={props.currentDir}
          />
        </Show>
      </div>

      <div class="shrink-0 flex items-center gap-1 px-3 py-2 border-t border-border/40">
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
        <GlyphButton glyph="help" look="quiet" size="md" onClick={props.onOpenHelp} aria-label={props.helpLabel()} />
        <div class="ml-auto min-w-0">
          <DropdownMenu placement={props.mobile ? "top-end" : "right-end"}>
            <DropdownMenu.Trigger
              class="flex min-w-0 items-center gap-2 rounded-lg px-1.5 py-1 transition-colors hover:bg-hover"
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
                <span class="max-w-24 truncate type-body-sm text-muted-foreground">{signedInUser()!.displayName}</span>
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
