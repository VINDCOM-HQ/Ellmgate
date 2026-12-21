import { createMemo, For, Show, type Accessor, type JSX } from "solid-js"
import { useWorkspaceStore } from "@/context/workspace/workspace-store"
import type { LocalProject } from "@/context/workbench/workbench"
import { useLocale } from "@/context/locale/locale"
import { toBase64Url } from "@ellmgate-ai/util/base64url"
import { Icon } from "@ellmgate-ai/ui/display/icon"
import { childMapByParent, sortedRootSessions, sortSessions } from "./helpers"
import { SessionItem } from "./session-item"
import { pinnedFirst, withPinnedChats, type SidebarPins } from "./sidebar-pins"
import { useSidebarRename } from "./sidebar-rename"
import type { AgentSession } from "@ellmgate-ai/sdk"

export type SidebarChatsPanelProps = {
  projects: Accessor<LocalProject[]>
  pins: SidebarPins
  mobile?: boolean
  sidebarExpanded: Accessor<boolean>
  sidebarHovering: Accessor<boolean>
  nav: Accessor<HTMLElement | undefined>
  hoverSession: Accessor<string | undefined>
  setHoverSession: (id: string | undefined) => void
  clearHoverProjectSoon: () => void
  prefetchSession: (session: AgentSession, priority?: "high" | "low") => void
  archiveSession: (session: AgentSession) => Promise<void>
  deleteSession: (session: AgentSession) => void
}

export function SidebarChatsPanel(props: SidebarChatsPanelProps): JSX.Element {
  const workspaceStore = useWorkspaceStore()
  const rename = useSidebarRename()
  const { t } = useLocale()
  const projectStores = () =>
    props.projects().map((project) => ({
      directory: project.worktree,
      store: workspaceStore.child(project.worktree, { bootstrap: false })[0],
    }))

  const allSessions = createMemo(() => {
    const now = Date.now()
    const roots = projectStores().flatMap(({ directory, store }) =>
      store.session ? sortedRootSessions(store.session, directory, now) : [],
    )
    const pinned = props.pins.pinnedChats().filter((session) => !session.archivedAt)
    return pinnedFirst(withPinnedChats(roots.toSorted(sortSessions(now)), pinned), props.pins.chatPinned)
  })

  const sessionTree = createMemo(() => childMapByParent(projectStores().flatMap(({ store }) => store.session ?? [])))

  return (
    <div class="flex flex-col h-full min-h-0">
      <div class="flex-1 min-h-0 overflow-y-auto overflow-x-hidden px-2 pt-0.5 pb-2">
        <Show
          when={allSessions().length > 0}
          fallback={
            <div class="flex flex-col items-center justify-center gap-2 pt-8 text-center">
              <Icon name="speech-bubble" size="lg" class="text-subtle-foreground" />
              <p class="type-body text-subtle-foreground">{t("nav.chats.none")}</p>
            </div>
          }
        >
          <div class="flex flex-col gap-0.5">
            <For each={allSessions()}>
              {(session) => (
                <SessionItem
                  session={session}
                  slug={`/${toBase64Url(session.workspacePath)}`}
                  mobile={props.mobile}
                  popover={!props.mobile}
                  children={sessionTree()}
                  sidebarExpanded={props.sidebarExpanded}
                  sidebarHovering={props.sidebarHovering}
                  nav={props.nav}
                  hoverSession={props.hoverSession}
                  setHoverSession={props.setHoverSession}
                  clearHoverProjectSoon={props.clearHoverProjectSoon}
                  prefetchSession={props.prefetchSession}
                  archiveSession={props.archiveSession}
                  deleteSession={props.deleteSession}
                  pinned={props.pins.chatPinned(session)}
                  pinsReady={props.pins.ready()}
                  togglePin={() => props.pins.toggleChat(session)}
                  renameSession={() => rename.chat(session)}
                />
              )}
            </For>
          </div>
        </Show>
      </div>
    </div>
  )
}
