export type WebuiThemeId = "dark" | "dim" | "light"

export const WEBUI_THEME_STORAGE_KEY = "ellmgate:webui:theme"

const VALID: WebuiThemeId[] = ["dark", "dim", "light"]

export function isWebuiThemeId(s: string | null | undefined): s is WebuiThemeId {
  return s !== null && s !== undefined && (VALID as string[]).includes(s)
}

export function isWebuiPreAuthPath(pathname: string): boolean {
  if (pathname === "/login" || pathname.startsWith("/login/")) return true
  if (pathname === "/auth/callback" || pathname.startsWith("/auth/callback/")) return true
  return false
}

export function readWebuiTheme(): WebuiThemeId {
  try {
    const raw = localStorage.getItem(WEBUI_THEME_STORAGE_KEY)
    if (isWebuiThemeId(raw)) return raw
  } catch {}
  return "dark"
}

export function persistWebuiTheme(theme: WebuiThemeId): void {
  try {
    localStorage.setItem(WEBUI_THEME_STORAGE_KEY, theme)
  } catch {}
}

export function applyForcedLoginDark(): void {
  if (typeof document === "undefined") return
  document.documentElement.dataset.webuiTheme = "dark"
  document.documentElement.classList.add("dark")
}

export function restoreWebuiThemeFromStorage(): void {
  if (typeof document === "undefined") return
  const theme = readWebuiTheme()
  document.documentElement.dataset.webuiTheme = theme
  document.documentElement.classList.toggle("dark", theme === "dark" || theme === "dim")
}

export function seedWebuiDocumentTheme(
  pathname: string = typeof location !== "undefined" ? location.pathname : "/",
): void {
  if (typeof document === "undefined") return
  if (isWebuiPreAuthPath(pathname)) {
    applyForcedLoginDark()
    return
  }
  restoreWebuiThemeFromStorage()
}
