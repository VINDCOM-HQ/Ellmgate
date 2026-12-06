import type { ScrollMark } from "./scroll-memory"
import type { SessionTabs } from "./session-tabs"

export type ReviewDiffStyle = "unified" | "split"
export type SidebarTab = "chats" | "projects"
export type FileTreeTab = "changes" | "all"

export type SessionView = {
  scroll: Record<string, ScrollMark>
  reviewOpen?: string[]
  pendingMessage?: string
  pendingMessageAt?: number
}

export type TabHandoff = { dir: string; id: string; at: number }

export type FileTreeState = { opened: boolean; width: number; tab: FileTreeTab }

export const PANEL_WIDTH = 344
export const SESSION_WIDTH = 600

export const FILE_TREE_FALLBACK: FileTreeState = { opened: true, width: PANEL_WIDTH, tab: "changes" }

export function initialWorkbenchState() {
  return {
    sidebar: {
      opened: true,
      width: PANEL_WIDTH,
      workspaces: {} as Record<string, boolean>,
      workspacesDefault: false,
      tab: "chats" as SidebarTab,
    },
    review: { diffStyle: "split" as ReviewDiffStyle, panelOpened: false },
    fileTree: { opened: false, width: PANEL_WIDTH, tab: "changes" as FileTreeTab },
    session: { width: SESSION_WIDTH },
    mobileSidebar: { opened: false },
    sessionTabs: {} as Record<string, SessionTabs>,
    sessionView: {} as Record<string, SessionView>,
    handoff: { tabs: undefined as TabHandoff | undefined },
  }
}

export type WorkbenchState = ReturnType<typeof initialWorkbenchState>
