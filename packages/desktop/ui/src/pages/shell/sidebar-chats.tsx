import { createMemo, createSignal, For, Show, type Accessor, type JSX } from "solid-js"
import { useNavigate } from "@solidjs/router"
import { useWorkspaceStore } from "@/context/workspace/workspace-store"
import { useWorkbench, type LocalProject } from "@/context/workbench/workbench"
import { useLocale } from "@/context/locale/locale"
import { useEngineConnection } from "@/context/engine/engine-connection"
import { toBase64Url } from "@ellmgate-ai/util/base64url"
import { Button } from "@ellmgate-ai/ui/controls/button"
import { Icon } from "@ellmgate-ai/ui/display/icon"
import { childMapByParent, filterSessionsByTitle, sortedRootSessions, sortSessions } from "./helpers"
import { SessionItem } from "./session-item"
import { newChatDirectory } from "./workspace-order"
import type { AgentSession } from "@ellmgate-ai/sdk"

export type SidebarChatsPanelProps = {
  projects: Accessor<LocalProject[]>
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
  const homedir = () => workspaceStore.data.path.homePath
  const bench = useWorkbench()
  const [searchQuery, setSearchQuery] = createSignal("")
  const { t } = useLocale()
  const connection = useEngineConnection()
  const projectStores = () =>
    props.projects().map((project) => ({
      directory: project.worktree,
      store: workspaceStore.child(project.worktree, { bootstrap: false })[0],
    }))
  const navigate = useNavigate()

  const allSessions = createMemo(() => {
    const now = Date.now()
    const roots = projectStores().flatMap(({ directory, store }) =>
      store.session ? sortedRootSessions(store.session, directory, now) : [],
    )
    return roots.toSorted(sortSessions(now))
  })

  const sessionTree = createMemo(() => childMapByParent(projectStores().flatMap(({ store }) => store.session ?? [])))

  const filteredSessions = createMemo(() => filterSessionsByTitle(allSessions(), searchQuery()))

  function handleNewChat() {
    const dir = newChatDirectory(homedir(), connection.projects.last())
    if (!dir) return
    bench.projects.open(dir)
    connection.projects.touch(dir)
    navigate(`/${toBase64Url(dir)}/session`)
  }

  return (
    <div class="flex flex-col h-full min-h-0">
      <div class="shrink-0 px-3 pt-1 pb-2">
        <Button size="md" class="w-full justify-center gap-2" onClick={handleNewChat}>
          <Icon name="plus-small" size="sm" />
          {t("nav.chats.start")}
        </Button>
      </div>

      <div class="shrink-0 px-3 pb-2">
        <input
          type="text"
          placeholder={t("nav.chats.filter")}
          value={searchQuery()}
          onInput={(e) => setSearchQuery(e.currentTarget.value)}
          class="w-full h-8 px-3 rounded-lg bg-inset type-body text-foreground placeholder:text-subtle-foreground border border-border/40 focus:outline-none focus:ring-1 focus:ring-primary"
        />
      </div>

      <div class="flex-1 min-h-0 overflow-y-auto overflow-x-hidden px-2 pt-0.5 pb-2">
        <Show
          when={filteredSessions().length > 0}
          fallback={
            <div class="flex flex-col items-center justify-center gap-2 pt-8 text-center">
              <Icon name="speech-bubble" size="lg" class="text-subtle-foreground" />
              <p class="type-body text-subtle-foreground">{t("nav.chats.none")}</p>
            </div>
          }
        >
          <div class="flex flex-col gap-0.5">
            <For each={filteredSessions()}>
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
                />
              )}
            </For>
          </div>
        </Show>
      </div>
    </div>
  )
}
