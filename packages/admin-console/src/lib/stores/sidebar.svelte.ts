import { resolveSidebarCollapsedFromWidth } from "./sidebar-width"

const SIDEBAR_STORAGE_KEY = "admin-console-sidebar-ui-v1"
const SIDEBAR_COOKIE_KEY = "__sidebar_collapsed"

function readPersistedCollapsed(): boolean {
  if (typeof window === "undefined") return false
  const raw = window.localStorage.getItem(SIDEBAR_STORAGE_KEY)
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as { collapsed?: unknown }
      if (typeof parsed.collapsed === "boolean") {
        return parsed.collapsed
      }
    } catch {
      return false
    }
  }
  return window.document.cookie.split("; ").includes(`${SIDEBAR_COOKIE_KEY}=1`)
}

function persistCollapsed(collapsed: boolean): void {
  if (typeof window === "undefined") return
  window.localStorage.setItem(SIDEBAR_STORAGE_KEY, JSON.stringify({ collapsed }))
  window.document.cookie = `${SIDEBAR_COOKIE_KEY}=${collapsed ? "1" : "0"}; Path=/; Max-Age=31536000; SameSite=Lax`
}

export const sidebarUi = $state({
  collapsed: readPersistedCollapsed(),
  dragWidth: null as number | null,
})

export function getSidebarState() {
  return {
    get collapsed() {
      return sidebarUi.collapsed
    },
    get effectivelyExpanded() {
      if (sidebarUi.dragWidth !== null) {
        return !resolveSidebarCollapsedFromWidth(sidebarUi.dragWidth)
      }
      return !sidebarUi.collapsed
    },
    get dragWidth() {
      return sidebarUi.dragWidth
    },
  }
}

export function toggleSidebar() {
  sidebarUi.collapsed = !sidebarUi.collapsed
  sidebarUi.dragWidth = null
  persistCollapsed(sidebarUi.collapsed)
}

export function setSidebarCollapsed(value: boolean) {
  sidebarUi.collapsed = value
  sidebarUi.dragWidth = null
  persistCollapsed(sidebarUi.collapsed)
}

export function setSidebarDragWidth(width: number | null): void {
  sidebarUi.dragWidth = width
}
