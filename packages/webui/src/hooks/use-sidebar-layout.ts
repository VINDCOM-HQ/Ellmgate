import { createSignal } from "solid-js"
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
  const [sidebarCollapsed, setSidebarCollapsed] = createSignal(readSidebarCollapsed())
  const [detailsPopoverOpen, setDetailsPopoverOpen] = createSignal(false)
  const [userProfileOpen, setUserProfileOpen] = createSignal(false)
  const [sessionsListExpanded, setSessionsListExpanded] = createSignal(readSessionsListExpanded())

  function toggleSessionsListExpanded() {
    setSessionsListExpanded((v) => {
      const next = !v
      persistSessionsListExpanded(next)
      return next
    })
  }

  function toggleSidebarCollapsed() {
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
    if (health().state === "ok") void chat.createSession()
  }

  return {
    sidebarCollapsed,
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
