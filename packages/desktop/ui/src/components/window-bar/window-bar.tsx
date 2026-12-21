import { createEffect, createMemo, Show, untrack } from "solid-js"
import { createStore } from "solid-js/store"
import { useLocation, useNavigate } from "@solidjs/router"
import { useTheme } from "@ellmgate-ai/ui/theme"
import { useHost } from "@/context/host/host-bridge"
import { useActions } from "@/context/actions/actions"
import { useLocale } from "@/context/locale/locale"
import { applyPath, backPath, forwardPath, type NavHistory } from "./nav-history"
import {
  applyWebviewTheme,
  invokeWindowAction,
  isInteractiveTarget,
  isWindowControl,
  type WindowAction,
} from "./desktop-window"
import { HistoryButton, MobileMenuButton, SidebarToggleButton, WindowsCaptionSlot } from "./bar-buttons"

const MAC_BAR_HEIGHT = 40
const MAC_TRAFFIC_LIGHTS_WIDTH = 72

type Step = (state: NavHistory) => { state: NavHistory; to: string } | undefined

function useRouteHistory() {
  const go = useNavigate()
  const where = useLocation()
  const [trail, setTrail] = createStore<NavHistory>({ stack: [], index: 0, action: undefined })

  createEffect(() => {
    const current = where.pathname + where.search + where.hash
    untrack(() => {
      const updated = applyPath(trail, current)
      if (updated !== trail) setTrail(updated)
    })
  })

  const stepper = (step: Step) => () => {
    const outcome = step(trail)
    if (!outcome) return
    setTrail(outcome.state)
    go(outcome.to)
  }

  return {
    back: stepper(backPath),
    forward: stepper(forwardPath),
    canBack: () => trail.index > 0,
    canForward: () => trail.index + 1 < trail.stack.length,
  }
}

type HostShape = { desktop: () => boolean; mac: () => boolean; windows: () => boolean; web: () => boolean }

function useHostShape(): HostShape {
  const host = useHost()
  const desktop = () => host.platform === "desktop"
  return {
    desktop,
    mac: createMemo(() => desktop() && host.os === "macos"),
    windows: createMemo(() => desktop() && host.os === "windows"),
    web: createMemo(() => host.platform === "web"),
  }
}

function useWindowGestures(desktop: () => boolean) {
  const gesture = (action: WindowAction, blocked: (event: MouseEvent) => boolean) => (event: MouseEvent) => {
    if (!desktop() || blocked(event)) return
    if (invokeWindowAction(action)) event.preventDefault()
  }
  return {
    drag: gesture("startDragging", (event) => event.buttons !== 1 || isInteractiveTarget(event.target)),
    maximize: gesture("toggleMaximize", (event) => isInteractiveTarget(event.target) || isWindowControl(event.target)),
  }
}

function useHistoryCommands(history: ReturnType<typeof useRouteHistory>) {
  const commands = useActions()
  const { t } = useLocale()
  const entries = [
    { id: "basic.goBack", label: "shared.btn.back", onSelect: history.back },
    { id: "basic.goForward", label: "shared.btn.forward", onSelect: history.forward },
  ] as const
  commands.register(() =>
    entries.map(({ label, ...entry }) => ({ ...entry, title: t(label), category: t("run.group.view") })),
  )
}

export function WindowBar() {
  const host = useHost()
  const { t } = useLocale()
  const theme = useTheme()
  const history = useRouteHistory()
  const shape = useHostShape()
  const gestures = useWindowGestures(shape.desktop)
  const scaled = (px: number) => `${px / (host.webviewZoom?.() ?? 1)}px`

  useHistoryCommands(history)

  createEffect(() => {
    if (shape.desktop()) applyWebviewTheme(theme.followsSystem() ? "system" : theme.mode())
  })

  return (
    <header
      data-component="window-bar"
      class="relative grid h-11 shrink-0 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-3 bg-frame text-frame-foreground"
      style={{ "min-height": shape.mac() ? scaled(MAC_BAR_HEIGHT) : undefined }}
      onMouseDown={gestures.drag}
      onDblClick={gestures.maximize}
    >
      <div class="flex min-w-0 items-center" classList={{ "pl-3": !shape.mac() }}>
        <Show when={shape.mac()} fallback={<MobileMenuButton width="w-[48px]" />}>
          <div class="h-full shrink-0" style={{ width: scaled(MAC_TRAFFIC_LIGHTS_WIDTH) }} />
          <MobileMenuButton width="w-10" />
        </Show>
        <div class="flex shrink-0 items-center gap-1.5">
          <SidebarToggleButton offset={shape.web() ? "ml-14" : "ml-2"} />
          <nav class="hidden shrink-0 items-center gap-1 xl:flex">
            <HistoryButton
              label={t("shared.btn.back")}
              icon="arrow-left"
              enabled={history.canBack()}
              onGo={history.back}
            />
            <HistoryButton
              label={t("shared.btn.forward")}
              icon="arrow-right"
              enabled={history.canForward()}
              onGo={history.forward}
            />
          </nav>
        </div>
        <div id="ellmgate-titlebar-left" class="flex min-w-0 items-center gap-3 px-2" />
      </div>

      <div class="pointer-events-none flex min-w-0 items-center justify-center lg:absolute lg:inset-0">
        <div id="ellmgate-titlebar-center" class="pointer-events-auto flex w-full min-w-0 justify-center lg:w-fit" />
      </div>

      <div
        class="flex min-w-0 items-center justify-end"
        classList={{ "pr-3": !shape.windows() }}
        onMouseDown={gestures.drag}
      >
        <div id="ellmgate-titlebar-right" class="flex shrink-0 items-center justify-end gap-1.5" />
        <Show when={shape.windows()}>
          <WindowsCaptionSlot />
        </Show>
      </div>
    </header>
  )
}
