const SESSION_KEY_PREFIX = "ellmgate:console-assistant:session:"
const OPEN_KEY_PREFIX = "ellmgate:console-assistant:open:"
const WIDTH_KEY_PREFIX = "ellmgate:console-assistant:width:"

export function consoleAssistantSessionStorageKey(tenantId: string): string {
  return `${SESSION_KEY_PREFIX}${tenantId}`
}

export function consoleAssistantOpenStorageKey(tenantId: string): string {
  return `${OPEN_KEY_PREFIX}${tenantId}`
}

export function readConsoleAssistantSessionId(tenantId: string): string | null {
  if (typeof sessionStorage === "undefined") return null
  const value = sessionStorage.getItem(consoleAssistantSessionStorageKey(tenantId))
  if (!value) return null
  return value
}

export function writeConsoleAssistantSessionId(tenantId: string, sessionId: string): void {
  if (typeof sessionStorage === "undefined") return
  sessionStorage.setItem(consoleAssistantSessionStorageKey(tenantId), sessionId)
}

export function clearConsoleAssistantSessionId(tenantId: string): void {
  if (typeof sessionStorage === "undefined") return
  sessionStorage.removeItem(consoleAssistantSessionStorageKey(tenantId))
}

export function readConsoleAssistantOpen(tenantId: string): boolean {
  if (typeof sessionStorage === "undefined") return false
  return sessionStorage.getItem(consoleAssistantOpenStorageKey(tenantId)) === "1"
}

export function writeConsoleAssistantOpen(tenantId: string, open: boolean): void {
  if (typeof sessionStorage === "undefined") return
  sessionStorage.setItem(consoleAssistantOpenStorageKey(tenantId), open ? "1" : "0")
}

export function consoleAssistantWidthStorageKey(tenantId: string): string {
  return `${WIDTH_KEY_PREFIX}${tenantId}`
}

export function readConsoleAssistantWidth(tenantId: string): number | null {
  if (typeof localStorage === "undefined") return null
  const value = localStorage.getItem(consoleAssistantWidthStorageKey(tenantId))
  if (!value) return null
  const parsed = Number.parseInt(value, 10)
  return Number.isFinite(parsed) ? parsed : null
}

export function writeConsoleAssistantWidth(tenantId: string, width: number): void {
  if (typeof localStorage === "undefined") return
  localStorage.setItem(consoleAssistantWidthStorageKey(tenantId), String(Math.round(width)))
}

export function clearConsoleAssistantPersistence(tenantId: string): void {
  clearConsoleAssistantSessionId(tenantId)
  if (typeof sessionStorage === "undefined") return
  sessionStorage.removeItem(consoleAssistantOpenStorageKey(tenantId))
}
