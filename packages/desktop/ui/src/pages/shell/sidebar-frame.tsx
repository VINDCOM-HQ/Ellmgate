import { Show, type JSX } from "solid-js"
import { Splitter } from "@ellmgate-ai/ui/layout/splitter"
import { useWorkbench } from "@/context/workbench/workbench"
import { useLocale } from "@/context/locale/locale"
import { SidebarContent, type SidebarContentProps } from "./sidebar-shell"
import type { SidebarHover } from "./sidebar-hover"

export const SIDEBAR_MIN_WIDTH = 244
export const SIDEBAR_RAIL_WIDTH = 48

export const sidebarMaxWidth = (viewport: number) => viewport * 0.3 + 64

export const desktopSidebarWidth = (opened: boolean, width: number) =>
  opened ? `${Math.max(width, SIDEBAR_MIN_WIDTH)}px` : "0px"

type FrameProps = {
  hover: SidebarHover
  sidebar: Omit<SidebarContentProps, "mobile">
  children: JSX.Element
  ready: boolean
}

const useNavLabel = () => {
  const i18n = useLocale()
  return () => i18n.t("nav.label")
}

function DesktopNav(props: Pick<FrameProps, "hover" | "sidebar">) {
  const panel = useWorkbench().sidebar
  const navLabel = useNavLabel()
  return (
    <nav
      aria-label={navLabel()}
      data-component="nav-rail-desktop"
      class="relative hidden shrink-0 xl:block"
      
      style={{ width: desktopSidebarWidth(panel.opened(), panel.width()) }}
      ref={(el) => props.hover.setNav(el)}
      onMouseEnter={props.hover.onNavEnter}
      onMouseLeave={props.hover.onNavLeave}
    >
      <div class="@container size-full contain-strict">
        <SidebarContent {...props.sidebar} />
      </div>
      <Show when={panel.opened()}>
        <Splitter
          direction="horizontal"
          size={panel.width()}
          min={SIDEBAR_MIN_WIDTH}
          max={sidebarMaxWidth(window.innerWidth)}
          collapseBelow={SIDEBAR_MIN_WIDTH}
          onSizeChange={panel.resize}
          onCollapse={panel.close}
        />
      </Show>
    </nav>
  )
}

function MobileNav(props: Pick<FrameProps, "sidebar">) {
  const drawer = useWorkbench().mobileSidebar
  const navLabel = useNavLabel()
  const shown = () => drawer.opened()
  return (
    <div class="xl:hidden">
      <div
        class="fixed inset-x-0 top-10 bottom-0 z-40 transition-opacity duration-200"
        classList={{ "pointer-events-auto opacity-100": shown(), "pointer-events-none opacity-0": !shown() }}
        onClick={(event) => {
          if (event.target === event.currentTarget) drawer.hide()
        }}
      />
      <nav
        aria-label={navLabel()}
        data-component="nav-rail-mobile"
        class="@container fixed top-10 bottom-0 left-0 z-50 w-72 bg-frame shadow-overlay transition-transform duration-200 ease-out"
        classList={{ "translate-x-0": shown(), "-translate-x-full": !shown() }}
        onClick={(event) => event.stopPropagation()}
      >
        <SidebarContent mobile {...props.sidebar} />
      </nav>
    </div>
  )
}

export function SidebarFrame(props: FrameProps) {
  const panel = useWorkbench().sidebar
  return (
    <div class="flex min-h-0 flex-1">
      <DesktopNav hover={props.hover} sidebar={props.sidebar} />
      <MobileNav sidebar={props.sidebar} />
      <main
        data-component="app-panel"
        data-sidebar={panel.opened() ? "open" : "closed"}
        class="app-panel flex min-w-0 flex-1 flex-col items-start overflow-hidden contain-strict"
        classList={{ "xl:ml-1.5": !panel.opened() }}
      >
        <Show when={props.ready} fallback={<div class="size-full" />}>
          {props.children}
        </Show>
      </main>
    </div>
  )
}
