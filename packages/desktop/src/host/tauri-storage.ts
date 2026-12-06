import { Store } from "@tauri-apps/plugin-store"
import { storageRegistry } from "./storage-registry"

function flushWhenBackgrounded(flushAll: () => Promise<void>): void {
  window.addEventListener("pagehide", () => void flushAll())
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") void flushAll()
  })
}

export function tauriStorage() {
  const registry = storageRegistry((name) => Store.load(name))
  flushWhenBackgrounded(registry.flushAll)
  return registry.open
}
