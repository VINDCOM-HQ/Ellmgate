import { createRoot, createSignal } from "solid-js"
import { getCurrentWindow } from "@tauri-apps/api/window"
import type { SnapTargetPointer } from "./bindings"

function createWindowChromeState() {
  const win = getCurrentWindow()
  const [maximized, setMaximized] = createSignal(false)
  const [focused, setFocused] = createSignal(true)
  const [pointer, setPointer] = createSignal<SnapTargetPointer>("leave")
  const refreshMaximized = () =>
    void win
      .isMaximized()
      .then(setMaximized)
      .catch(() => undefined)
  refreshMaximized()
  void win
    .isFocused()
    .then(setFocused)
    .catch(() => undefined)
  void win.onResized(refreshMaximized).catch(() => undefined)
  void win.onFocusChanged((event) => setFocused(event.payload)).catch(() => undefined)
  return { win, maximized, focused, pointer, setPointer }
}

export type WindowChromeState = ReturnType<typeof createWindowChromeState>

const shared: { state?: WindowChromeState } = {}

export function windowChromeState(): WindowChromeState {
  shared.state ??= createRoot(() => createWindowChromeState())
  return shared.state
}
