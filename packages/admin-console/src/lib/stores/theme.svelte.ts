import { isForcedDarkPath } from "./theme-forced-dark"

export type ColorMode = "light" | "dark" | "system"

const COOKIE_NAME = "__color_mode"
const MODE_ORDER: ColorMode[] = ["system", "light", "dark"]
const ONE_YEAR_SECONDS = 60 * 60 * 24 * 365

let mode = $state<ColorMode>("system")
let systemPrefersDark = $state(false)

function isColorMode(value: string | undefined): value is ColorMode {
  return value === "light" || value === "dark" || value === "system"
}

function readCookie(): ColorMode {
  if (typeof document === "undefined") return "system"
  const match = document.cookie.match(/(?:^|;\s*)__color_mode=(\w+)/)
  const value = match?.[1]
  return isColorMode(value) ? value : "system"
}

function persist(value: ColorMode): void {
  if (typeof document === "undefined") return
  const secure = location.protocol === "https:" ? "; Secure" : ""
  document.cookie = `${COOKIE_NAME}=${value}; Path=/; Max-Age=${ONE_YEAR_SECONDS}; SameSite=Lax${secure}`
}

function effectiveDark(): boolean {
  return mode === "dark" || (mode === "system" && systemPrefersDark)
}

function applyDocumentTheme(dark: boolean): void {
  if (typeof document === "undefined") return
  document.documentElement.classList.toggle("dark", dark)
  document.documentElement.dataset.theme = dark ? "dark" : "light"
}

function apply(): void {
  if (typeof document === "undefined") return
  const pathname = typeof location !== "undefined" ? location.pathname : ""
  if (isForcedDarkPath(pathname)) {
    applyDocumentTheme(true)
    return
  }
  applyDocumentTheme(effectiveDark())
}

export function applyThemeForPath(pathname: string): void {
  if (typeof document === "undefined") return
  if (isForcedDarkPath(pathname)) {
    applyDocumentTheme(true)
    return
  }
  applyDocumentTheme(effectiveDark())
}

export function initTheme(): () => void {
  if (typeof window === "undefined") return () => {}
  mode = readCookie()
  const mediaQuery = window.matchMedia("(prefers-color-scheme: dark)")
  systemPrefersDark = mediaQuery.matches
  apply()
  const onChange = (event: MediaQueryListEvent) => {
    systemPrefersDark = event.matches
    if (mode === "system") apply()
  }
  mediaQuery.addEventListener("change", onChange)
  return () => mediaQuery.removeEventListener("change", onChange)
}

export function setThemeMode(value: ColorMode): void {
  mode = value
  persist(value)
  apply()
}

export function cycleTheme(): void {
  const index = MODE_ORDER.indexOf(mode)
  const next = MODE_ORDER[(index + 1) % MODE_ORDER.length]
  setThemeMode(next)
}

export function getThemeState() {
  return {
    get mode() {
      return mode
    },
    get effectiveDark() {
      return effectiveDark()
    },
  }
}
