import type { ThreadBlock } from "@/types/chat-thread"

export function messagesScrollSig(list: Array<{ info: { id: string }; parts: ThreadBlock[] }> | undefined): string {
  if (!list?.length) return ""
  return list
    .map((r) => {
      const textLen = r.parts.reduce((acc, p) => {
        if (p.type === "text") return acc + p.text.length
        return acc
      }, 0)
      return `${r.info.id}:${r.parts.length}:${textLen}`
    })
    .join("|")
}

export type WebuiHealth = { state: "ok" | "loading" | "offline"; version?: string; detail?: string }

export const SIDEBAR_COLLAPSED_KEY = "ellmgate:webui:sidebar-collapsed"
export const SESSION_LIST_EXPANDED_KEY = "ellmgate:webui:sessions-expanded"
export const WEBUI_SIDEBAR_ID = "webui-sidebar"
export const WEBUI_CHAT_MESSAGES_ID = "webui-chat-messages"

export function userInitials(displayName: string, email: string): string {
  const name = displayName.trim()
  const source = name.length > 0 ? name : (email.split("@")[0] ?? "")
  const parts = source
    .split(/[\s._-]+/)
    .map((p) => p.trim())
    .filter(Boolean)
  if (parts.length >= 2) return `${parts[0]![0] ?? ""}${parts[1]![0] ?? ""}`.toUpperCase()
  const single = parts[0] ?? ""
  return single.slice(0, 2).toUpperCase() || "U"
}

export const SIDEBAR_TOGGLE_BTN_CLASS =
  "touch:h-10 touch:w-10 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-subtle-foreground transition-colors hover:bg-[color:var(--webui-hover-subtle)] hover:text-foreground focus:outline-none focus-visible:bg-[color:var(--webui-hover-subtle)] disabled:opacity-50"

export function readSidebarCollapsed(): boolean {
  try {
    return localStorage.getItem(SIDEBAR_COLLAPSED_KEY) === "true"
  } catch {
    return false
  }
}

export function persistSidebarCollapsed(value: boolean) {
  try {
    localStorage.setItem(SIDEBAR_COLLAPSED_KEY, value ? "true" : "false")
  } catch {}
}

export function readSessionsListExpanded(): boolean {
  try {
    return localStorage.getItem(SESSION_LIST_EXPANDED_KEY) !== "false"
  } catch {
    return true
  }
}

const LEGACY_PINNED_KEY_PREFIX = "ellmgate:webui:pinned:"

function legacyPinnedKeys(storage: Storage): string[] {
  return Array.from({ length: storage.length }, (_, index) => storage.key(index)).filter(
    (key): key is string => key != null && key.startsWith(LEGACY_PINNED_KEY_PREFIX),
  )
}

export function removeLegacyPinnedKeys(readStorage: () => Storage = () => localStorage): void {
  try {
    const storage = readStorage()
    for (const key of legacyPinnedKeys(storage)) storage.removeItem(key)
  } catch {}
}

export function persistSessionsListExpanded(value: boolean) {
  try {
    localStorage.setItem(SESSION_LIST_EXPANDED_KEY, value ? "true" : "false")
  } catch {}
}
