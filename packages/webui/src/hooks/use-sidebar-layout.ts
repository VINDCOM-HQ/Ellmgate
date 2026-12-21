import { createSignal, onCleanup, onMount } from "solid-js"
import type { useGatewayChat } from "@/hooks/use-gateway-chat"
import {
  persistSessionsListExpanded,
  persistSidebarCollapsed,
  readSessionsListExpanded,
  readSidebarCollapsed,
  type WebuiHealth,
} from "@/app-helpers"

export function useSidebarLayout(options: { chat: ReturnType<typeof useGatewayChat>; health: () => WebuiHealth }) {
  const { chat, health } = options
  const [desktopCollapsed, setSidebarCollapsed] = createSignal(readSidebarCollapsed())
  const [detailsPopoverOpen, setDetailsPopoverOpen] = createSignal(false)
  const [userProfileOpen, setUserProfileOpen] = createSignal(false)
  const [sessionsListExpanded, setSessionsListExpanded] = createSignal(readSessionsListExpanded())

  const [narrow, setNarrow] = createSignal(false)
  const [mobileSidebarOpen, setMobileSidebarOpen] = createSignal(false)
  const sidebarCollapsed = () => !narrow() && desktopCollapsed()

  onMount(() => {
    const media = window.matchMedia("(max-width: 767px)")
    const update = () => {
      setNarrow(media.matches)
      setMobileSidebarOpen(false)
      setDetailsPopoverOpen(false)
      setUserProfileOpen(false)
    }
    update()
    media.addEventListener("change", update)
    onCleanup(() => media.removeEventListener("change", update))
  })

  function closeMobileSidebar() {
    if (!mobileSidebarOpen()) return
    setMobileSidebarOpen(false)
    setDetailsPopoverOpen(false)
    setUserProfileOpen(false)
    queueMicrotask(() => document.getElementById("webui-mobile-sidebar-trigger")?.focus())
  }

  function toggleSessionsListExpanded() {
    setSessionsListExpanded((v) => {
      const next = !v
      persistSessionsListExpanded(next)
      return next
    })
  }

  function toggleSidebarCollapsed() {
    if (narrow()) {
      if (mobileSidebarOpen()) closeMobileSidebar()
      else setMobileSidebarOpen(true)
      return
    }
    setSidebarCollapsed((c) => {
      const next = !c
      persistSidebarCollapsed(next)
      if (!next) {
        setDetailsPopoverOpen(false)
      }
      return next
    })
  }

  function onChatsTabClick() {
    if (sidebarCollapsed()) {
      setDetailsPopoverOpen(false)
    }
    if (health().state === "ok") {
      void chat.createSession()
      closeMobileSidebar()
    }
  }

  return {
    sidebarCollapsed,
    mobileSidebarOpen,
    closeMobileSidebar,
    setSidebarCollapsed,
    detailsPopoverOpen,
    setDetailsPopoverOpen,
    userProfileOpen,
    setUserProfileOpen,
    sessionsListExpanded,
    setSessionsListExpanded,
    toggleSessionsListExpanded,
    toggleSidebarCollapsed,
    onChatsTabClick,
  }
}

export type SidebarLayoutState = ReturnType<typeof useSidebarLayout>
