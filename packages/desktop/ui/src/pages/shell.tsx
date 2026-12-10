import { createEffect, createMemo, type ParentProps } from "solid-js"
import { useNavigate, useParams } from "@solidjs/router"
import { Toast } from "@ellmgate-ai/ui/feedback/toast"
import { useModalStack } from "@ellmgate-ai/ui/providers/modal-stack"
import { useTheme } from "@ellmgate-ai/ui/theme"
import { useWorkbench } from "@/context/workbench/workbench"
import { useWorkspaceStore } from "@/context/workspace/workspace-store"
import { useEngineClient } from "@/context/engine/engine-client"
import { useHost } from "@/context/host/host-bridge"
import { usePreferences } from "@/context/preferences/preferences"
import { useEngineConnection } from "@/context/engine/engine-connection"
import { useAlerts } from "@/context/alerts/alerts"
import { useActions } from "@/context/actions/actions"
import { useLocale } from "@/context/locale/locale"
import { tryDecodeBase64 } from "@/utils/safe-base64"
import { PreferencesDialog } from "@/components/settings/preferences-dialog"
import { ProjectEditorDialog } from "@/components/project-editor/project-editor"
import { WindowBar } from "@/components/window-bar/window-bar"
import { getDraggableId } from "./shell/helpers"
import { createPrefetchController } from "./shell/prefetch-controller"
import { createAppearanceControls } from "./shell/appearance-controls"
import { createLayoutPageStore } from "./shell/page-store"
import { createSidebarHover } from "./shell/sidebar-hover"
import { useUpdatePoller } from "./shell/update-poller"
import { useAttentionAlerts } from "./shell/attention-alerts"
import type { AgentSession } from "@ellmgate-ai/sdk"
import { createWorkspaceActions } from "./shell/workspace-actions"
import { DialogDeleteSession } from "@/pages/chat/dialog-delete-session"
import { createProjectNavigation } from "./shell/project-navigation"
import { createSessionCycler } from "./shell/session-cycling"
import { buildLayoutCommands } from "./shell/layout-commands"
import { SidebarFrame } from "./shell/sidebar-frame"
import { useLayoutWorkspaces } from "./shell/layout-workspaces"
import {
  useProjectAutoselect,
  useProjectDeepLinks,
  useRememberProject,
  useRememberSession,
  useWindowChrome,
} from "./shell/layout-effects"

type DragMove = { draggable?: { id: string | number }; droppable?: { id: string | number } | null }

function useProjectReorder() {
  const panes = useWorkbench()
  return ({ draggable, droppable }: DragMove) => {
    if (!draggable || !droppable) return
    const moving = String(draggable.id)
    const list = panes.projects.list()
    const from = list.findIndex((entry) => entry.worktree === moving)
    const to = list.findIndex((entry) => entry.worktree === String(droppable.id))
    if (to !== -1 && from !== to) panes.projects.move(moving, to)
  }
}

export default function Layout(props: ParentProps) {
  const page = createLayoutPageStore()
  const route = useParams()
  const engine = useEngineClient()
  const synced = useWorkspaceStore()
  const panes = useWorkbench()
  const host = useHost()
  const prefs = usePreferences()
  const servers = useEngineConnection()
  const alerts = useAlerts()
  const dialogs = useModalStack()
  const registry = useActions()
  const lang = useLocale()
  const go = useNavigate()
  const theme = useTheme()

  const pageReady = createMemo(() => page.ready())
  const layoutReady = createMemo(() => panes.ready())
  const currentDir = createMemo(() => tryDecodeBase64(route.dir) ?? "")
  const routeRef = () => ({ dir: route.dir, id: route.id })

  const hover = createSidebarHover({
    sidebarOpened: () => panes.sidebar.opened(),
    warmDirectory: (directory) => void synced.child(directory),
    route: routeRef,
  })
  const appearance = createAppearanceControls({ theme, i18n: lang })
  const nav = createProjectNavigation({
    workbench: panes,
    engineLink: servers,
    hostBridge: host,
    dialog: dialogs,
    i18n: lang,
    navigate: go,
    lastSession: (directory) => page.store.lastSession[directory],
    resetHover: hover.resetIfFloating,
  })
  const actions = createWorkspaceActions({
    engineClient: engine,
    workspaceStore: synced,
    i18n: lang,
    workbench: panes,
    page,
    navigate: go,
    route: routeRef,
    resetHover: hover.resetIfFloating,
  })

  useUpdatePoller({ hostBridge: host, preferences: prefs, i18n: lang })
  useAttentionAlerts({
    engineClient: engine,
    workspaceStore: synced,
    i18n: lang,
    hostBridge: host,
    preferences: prefs,
    currentDir,
    currentSession: () => route.id,
    navigate: go,
  })
  useWindowChrome()

  const autoselecting = useProjectAutoselect({ pageReady, layoutReady, nav })
  const workspaces = useLayoutWorkspaces({ page, currentDir, ready: () => pageReady() && layoutReady() })
  useRememberProject(pageReady, workspaces.currentProject)
  useRememberSession(page)
  useProjectDeepLinks((directory) => nav.openProject(directory))

  const prefetch = createPrefetchController({ engineClient: engine, workspaceStore: synced })
  createEffect(() => {
    void route.dir
    void engine.url
    prefetch.invalidate()
  })

  const cycler = createSessionCycler({
    sessions: workspaces.currentSessions,
    activeId: () => route.id,
    prefetch: prefetch.prefetchSession,
    open: nav.goToSession,
    unseenCount: (id) => alerts.session.unseenCount(id),
  })

  const openSettings = () => dialogs.open(() => <PreferencesDialog />)
  const confirmDeleteSession = (session: AgentSession) =>
    dialogs.open(() => (
      <DialogDeleteSession
        name={session.title || lang.t("chats.untitled")}
        i18n={lang}
        dialog={dialogs}
        onConfirm={() => actions.deleteSession(session)}
      />
    ))
  const archiveCurrent = () => {
    const active = workspaces.currentSessions().find((session) => session.id === route.id)
    if (active) void actions.archiveSession(active)
  }
  const exportConfig = () => {
    const dir = currentDir()
    return dir ? synced.child(dir, { bootstrap: false })[0].config : synced.data.config
  }

  registry.register("layout", () =>
    buildLayoutCommands({
      i18n: lang,
      workbench: panes,
      theme,
      dialog: dialogs,
      appearance,
      route: routeRef(),
      currentDir: currentDir(),
      currentProject: workspaces.currentProject(),
      workspacesEnabled: workspaces.workspacesEnabled(),
      exportConfig: exportConfig(),
      chooseProject: () => void nav.chooseProject(),
      openSettings,
      stepSession: cycler.step,
      stepUnseenSession: cycler.stepUnseen,
      archiveCurrent,
      createWorkspace: actions.createWorkspace,
    }),
  )

  const reorder = useProjectReorder()

  const startDrag = (event: Parameters<typeof getDraggableId>[0]) => {
    const dragged = getDraggableId(event)
    if (!dragged) return
    hover.clearProject()
    page.setStore("activeProject", dragged)
  }

  return (
    <div class="relative flex min-h-0 flex-1 select-none flex-col bg-background [&_[contenteditable]]:select-text [&_input]:select-text [&_textarea]:select-text">
      <WindowBar />
      <SidebarFrame
        hover={hover}
        ready={!autoselecting()}
        sidebar={{
          opened: () => panes.sidebar.opened(),
          aimMove: hover.aimMove,
          projects: () => panes.projects.list(),
          handleDragStart: startDrag,
          handleDragEnd: () => page.setStore("activeProject", undefined),
          handleDragOver: reorder,
          openProjectLabel: lang.t("run.project.pick"),
          onOpenProject: () => void nav.chooseProject(),
          onSelectProject: (worktree) => nav.goToProject(worktree),
          onCloseProject: nav.closeProject,
          onEditProject: (project) => dialogs.open(() => <ProjectEditorDialog project={project} />),
          homedir: () => synced.data.path.homePath,
          currentDir,
          settingsLabel: () => lang.t("nav.prefs"),
          settingsKeybind: () => registry.keybind("prefs:show"),
          onOpenSettings: openSettings,
          sidebarHovering: hover.hovering,
          nav: hover.nav,
          hoverSession: hover.session,
          setHoverSession: hover.setSession,
          clearHoverProjectSoon: hover.clearProjectSoon,
          prefetchSession: prefetch.prefetchSession,
          archiveSession: actions.archiveSession,
          deleteSession: confirmDeleteSession,
        }}
      >
        {props.children}
      </SidebarFrame>
      <Toast.Region />
    </div>
  )
}
