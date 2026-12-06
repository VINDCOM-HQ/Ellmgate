import { getCurrentWindow } from "@tauri-apps/api/window"
import { commands, events, type SnapTargetPointer } from "./bindings"
import { createSnapTargetTracker, type SnapTargetPorts } from "./snap-target-tracker"

const nativePorts: SnapTargetPorts = {
  place: (bounds) => commands.placeSnapTarget(bounds),
  onPointer: (handler) => events.snapTargetChanged.listen((event) => handler(event.payload.pointer)),
  onScaleChanged: (handler) => getCurrentWindow().onScaleChanged(handler),
  observeSize: (element, handler) => {
    const observer = new ResizeObserver(handler)
    observer.observe(element)
    return () => observer.disconnect()
  },
  onViewportResize: (handler) => {
    globalThis.addEventListener("resize", handler)
    return () => globalThis.removeEventListener("resize", handler)
  },
  scale: () => globalThis.devicePixelRatio,
}

export function trackSnapTarget(element: HTMLElement, onPointer: (pointer: SnapTargetPointer) => void): () => void {
  return createSnapTargetTracker(element, onPointer, nativePorts)
}
