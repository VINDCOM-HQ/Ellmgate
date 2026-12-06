import { getCurrentWebview } from "@tauri-apps/api/webview"
import { type as ostype } from "@tauri-apps/plugin-os"
import { createSignal } from "solid-js"
import { holdsZoomModifier, zoomAfterKey } from "./zoom-keys"

const isMac = ostype() === "macos"
const [zoomLevel, setZoomLevel] = createSignal(1)

function applyZoom(level: number): void {
  setZoomLevel(level)
  void getCurrentWebview()
    .setZoom(level)
    .catch(() => undefined)
}

export function trackZoomShortcuts(target: Window): void {
  target.addEventListener("keydown", (event) => {
    if (holdsZoomModifier(event, isMac)) applyZoom(zoomAfterKey(event.key, zoomLevel()))
  })
}

export { zoomLevel }
