import { fetch as tauriFetch } from "@tauri-apps/plugin-http"
import { render } from "solid-js/web"
import { applyLocale, loadSavedLocale, t } from "./l10n"
import { installAppMenu } from "./shell/app-menu"
import { watchDeepLinks } from "./shell/deep-link-listener"
import { DesktopRoot } from "./shell/desktop-root"
import { routeSecureRequests } from "./shell/https-transport"
import { menuCommandBridge } from "./shell/menu-bridge"
import { silenceStreamTeardownRejections } from "./shell/stream-teardown"
import { trackZoomShortcuts } from "./shell/zoom-level"
import { drawsOwnWindowChrome } from "./platform"
import { markCustomWindowFrame } from "./window-captions"
import "./shell/desktop-type.css"
import "@ellmgate-ai/ui/styles/auth-shell"
import "./shell/window-chrome.css"

const LANGUAGE_CHANGED_EVENT = "ellmgate:language-changed"

function hardenWindow(win: Window): void {
  trackZoomShortcuts(win)
  globalThis.fetch = routeSecureRequests(globalThis.fetch, tauriFetch)
  silenceStreamTeardownRejections(win)
}

function rootElement(): HTMLElement {
  const element = document.getElementById("root")
  if (element instanceof HTMLElement) return element
  throw new Error(t("failure.boot.rootElementMissing"))
}

function localeFromEvent(event: Event): unknown {
  return event instanceof CustomEvent ? event.detail?.locale : undefined
}

function startMenu(dispatch: (id: string) => void): void {
  void installAppMenu(dispatch)
  globalThis.addEventListener(LANGUAGE_CHANGED_EVENT, (event) => {
    applyLocale(localeFromEvent(event))
    void installAppMenu(dispatch)
  })
}

function launch(): void {
  hardenWindow(window)
  if (drawsOwnWindowChrome) markCustomWindowFrame(document.documentElement)
  const root = rootElement()
  void loadSavedLocale()
  const bridge = menuCommandBridge()
  startMenu(bridge.dispatch)
  void watchDeepLinks()
  render(() => <DesktopRoot attachMenu={bridge.attach} />, root)
}

launch()
