import { createEffect, createMemo, on, onCleanup, type Accessor } from "solid-js"
import { createStore } from "solid-js/store"
import { createHoverIntent } from "@/utils/hover-intent"

export const NAV_LEAVE_DELAY_MS = 300

type HoverDeps = {
  sidebarOpened: Accessor<boolean>
  warmDirectory: (directory: string) => void
  route: Accessor<{ dir?: string; id?: string }>
}

export function createSidebarHover(deps: HoverDeps) {
  const [hover, setHover] = createStore({
    session: undefined as string | undefined,
    project: undefined as string | undefined,
    nav: undefined as HTMLElement | undefined,
  })
  const leave = { timer: undefined as number | undefined }

  const aim = createHoverIntent({
    enabled: () => !deps.sidebarOpened(),
    active: () => hover.project,
    el: () => hover.nav,
    onActivate: (directory) => {
      deps.warmDirectory(directory)
      setHover({ project: directory, session: undefined })
    },
  })

  const cancelLeave = () => {
    if (leave.timer === undefined) return
    clearTimeout(leave.timer)
    leave.timer = undefined
  }

  const reset = () => setHover({ project: undefined, session: undefined })
  const resetIfFloating = () => {
    if (!deps.sidebarOpened()) reset()
  }

  const hovering = createMemo(() => !deps.sidebarOpened() && hover.project !== undefined)
  const expanded = createMemo(() => deps.sidebarOpened() || hovering())

  createEffect(() => {
    if (!deps.sidebarOpened()) return
    aim.reset()
    setHover("project", undefined)
  })

  createEffect(() => {
    if (hover.project === undefined) aim.reset()
  })

  createEffect(
    on(
      deps.route,
      () => {
        if (deps.sidebarOpened() || !hover.project) return
        aim.reset()
        reset()
      },
      { defer: true },
    ),
  )

  onCleanup(() => {
    cancelLeave()
    aim.reset()
  })

  const onNavLeave = () => {
    aim.reset()
    if (!hovering()) return
    cancelLeave()
    leave.timer = window.setTimeout(() => {
      leave.timer = undefined
      reset()
    }, NAV_LEAVE_DELAY_MS)
  }

  return {
    session: () => hover.session,
    project: () => hover.project,
    nav: () => hover.nav,
    setNav: (el: HTMLElement | undefined) => setHover("nav", el),
    setSession: (id: string | undefined) => setHover("session", id),
    clearProject: () => setHover("project", undefined),
    clearProjectSoon: () => queueMicrotask(() => setHover("project", undefined)),
    resetIfFloating,
    hovering,
    expanded,
    aimMove: aim.move,
    onNavEnter: cancelLeave,
    onNavLeave,
  }
}

export type SidebarHover = ReturnType<typeof createSidebarHover>
