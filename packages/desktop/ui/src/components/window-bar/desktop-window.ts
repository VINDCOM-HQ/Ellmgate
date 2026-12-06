export type DesktopWindow = {
  startDragging?: () => Promise<void>
  toggleMaximize?: () => Promise<void>
}

type ThemedWebview = { setTheme?: (theme?: "light" | "dark" | null) => Promise<void> }

type TauriBridge = {
  window?: { getCurrentWindow?: () => DesktopWindow }
  webviewWindow?: { getCurrentWebviewWindow?: () => unknown }
}

const INTERACTIVE_SELECTOR = [
  "button",
  "a",
  "input",
  "textarea",
  "select",
  "option",
  "[role='button']",
  "[role='menuitem']",
  "[contenteditable='true']",
  "[contenteditable='']",
].join(", ")

export const WINDOW_CONTROLS_ATTRIBUTE = "data-window-chrome"

const bridge = (host: unknown): TauriBridge | undefined => (host as { __TAURI__?: TauriBridge }).__TAURI__

export const currentDesktopWindow = (host: unknown = window) => bridge(host)?.window?.getCurrentWindow?.()

export function applyWebviewTheme(scheme: string, host: unknown = window) {
  const acquire = bridge(host)?.webviewWindow?.getCurrentWebviewWindow
  const webview = acquire?.() as ThemedWebview | undefined
  if (!webview?.setTheme) return
  void webview.setTheme(scheme === "light" || scheme === "dark" ? scheme : null).catch(() => undefined)
}

export const isInteractiveTarget = (target: EventTarget | null) =>
  target instanceof Element && target.closest(INTERACTIVE_SELECTOR) !== null

export const isWindowControl = (target: EventTarget | null) =>
  target instanceof Element && target.closest(`[${WINDOW_CONTROLS_ATTRIBUTE}]`) !== null

export type WindowAction = keyof DesktopWindow

export function invokeWindowAction(action: WindowAction, host: unknown = window): boolean {
  const win = currentDesktopWindow(host)
  const run = win?.[action]
  if (!win || !run) return false
  void run.call(win).catch(() => undefined)
  return true
}
