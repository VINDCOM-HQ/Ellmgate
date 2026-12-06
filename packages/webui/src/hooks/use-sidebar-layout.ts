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
  const [sidebarPanel, setSidebarPanel] = createSignal<"chats" | "projects">("chats")
  const [sidebarCollapsed, setSidebarCollapsed] = createSignal(readSidebarCollapsed())
  const [detailsPopoverOpen, setDetailsPopoverOpen] = createSignal(false)
  const [userProfileOpen, setUserProfileOpen] = createSignal(false)
  const [collapsedProjectsOpen, setCollapsedProjectsOpen] = createSignal(false)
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
        setCollapsedProjectsOpen(false)
      }
      return next
    })
  }

  function onChatsTabClick() {
    if (sidebarCollapsed()) {
      setDetailsPopoverOpen(false)
      setCollapsedProjectsOpen(false)
    }
    if (sidebarPanel() === "chats") {
      if (health().state === "ok") void chat.createSession()
    } else {
      setSidebarPanel("chats")
    }
  }

  return {
    sidebarPanel,
    setSidebarPanel,
    sidebarCollapsed,
    setSidebarCollapsed,
    detailsPopoverOpen,
    setDetailsPopoverOpen,
    userProfileOpen,
    setUserProfileOpen,
    collapsedProjectsOpen,
    setCollapsedProjectsOpen,
    sessionsListExpanded,
    setSessionsListExpanded,
    toggleSessionsListExpanded,
    toggleSidebarCollapsed,
    onChatsTabClick,
  }
}

export type SidebarLayoutState = ReturnType<typeof useSidebarLayout>
