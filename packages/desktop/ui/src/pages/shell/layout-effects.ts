import { createEffect, createMemo, createSignal, on, onCleanup, onMount, untrack, type Accessor } from "solid-js"
import { useParams } from "@solidjs/router"
import { useWorkspaceStore } from "@/context/workspace/workspace-store"
import { useWorkbench, type LocalProject } from "@/context/workbench/workbench"
import { useAlerts } from "@/context/alerts/alerts"
import { useHost } from "@/context/host/host-bridge"
import { useEngineConnection } from "@/context/engine/engine-connection"
import { usePreferences } from "@/context/preferences/preferences"
import { tryDecodeBase64 } from "@/utils/safe-base64"
import { collectOpenProjectDeepLinks, deepLinkEvent, drainPendingDeepLinks } from "./deep-links"
import type { LayoutPageStore } from "./page-store"
import { startupDestination } from "./workspace-order"
import { SIDEBAR_RAIL_WIDTH } from "./sidebar-frame"

type Opener = {
  openProject: (directory: string, focus?: boolean) => void
  goToProject: (directory: string, options?: { newSession?: boolean }) => void
}

export function useProjectAutoselect(deps: {
  pageReady: Accessor<boolean>
  layoutReady: Accessor<boolean>
  nav: Opener
}) {
  const route = useParams()
  const panes = useWorkbench()
  const servers = useEngineConnection()
  const synced = useWorkspaceStore()
  const [pending, setPending] = createSignal(!tryDecodeBase64(route.dir))

  createEffect(() => {
    if (pending() && route.dir && tryDecodeBase64(route.dir)) setPending(false)
  })

  createEffect(
    on(
      () => ({ ready: deps.pageReady() && deps.layoutReady(), dir: route.dir, list: panes.projects.list() }),
      ({ ready, dir, list }) => {
        if (!ready || dir || !pending()) return
        const destination = startupDestination(list, servers.projects.last(), synced.data.path.homePath)
        if (!destination) return
        setPending(false)
        deps.nav.openProject(destination.directory, false)
        deps.nav.goToProject(destination.directory, { newSession: destination.newSession })
      },
    ),
  )

  return createMemo(() => {
    if (route.dir || !pending()) return false
    if (!deps.pageReady() || !deps.layoutReady()) return true
    return Boolean(startupDestination(panes.projects.list(), servers.projects.last(), synced.data.path.homePath))
  })
}

export function useRememberProject(pageReady: Accessor<boolean>, project: Accessor<LocalProject | undefined>) {
  const servers = useEngineConnection()
  createEffect(
    on(
      () => [pageReady(), project()] as const,
      ([ready, current]) => {
        if (ready && current && servers.projects.last() !== current.worktree) servers.projects.touch(current.worktree)
      },
      { defer: true },
    ),
  )
}

export function useRememberSession(page: LayoutPageStore) {
  const route = useParams()
  const alerts = useAlerts()
  createEffect(
    on(
      () => [page.ready(), route.dir, route.id] as const,
      ([ready, dir, id]) => {
        const directory = ready && dir && id ? tryDecodeBase64(dir) : undefined
        if (!directory || !id) return
        page.setStore("lastSession", directory, id)
        alerts.session.markViewed(id)
        const collapsed = untrack(() => page.store.workspaceExpanded[directory]) === false
        if (collapsed) page.setStore("workspaceExpanded", directory, true)
      },
      { defer: true },
    ),
  )
}

export function useWindowChrome() {
  const host = useHost()
  const prefs = usePreferences()
  const panes = useWorkbench()

  createEffect(
    on(prefs.ready, (ready) => {
      if (ready && prefs.desktop.alwaysOnTop()) void host.setAlwaysOnTop?.(true).catch(() => undefined)
    }),
  )

  createEffect(() => {
    const width = panes.sidebar.opened() ? panes.sidebar.width() : SIDEBAR_RAIL_WIDTH
    document.documentElement.style.setProperty("--dialog-left-margin", `${width}px`)
  })
}

export function useProjectDeepLinks(openProject: (directory: string) => void) {
  const servers = useEngineConnection()
  onMount(() => {
    const openAll = (urls: string[]) => {
      if (servers.isLocal()) collectOpenProjectDeepLinks(urls).forEach((directory) => openProject(directory))
    }
    const listener = (event: Event) => {
      const urls = (event as CustomEvent<{ urls: string[] }>).detail?.urls ?? []
      if (urls.length > 0) openAll(urls)
    }
    openAll(drainPendingDeepLinks(window))
    window.addEventListener(deepLinkEvent, listener)
    onCleanup(() => window.removeEventListener(deepLinkEvent, listener))
  })
}
