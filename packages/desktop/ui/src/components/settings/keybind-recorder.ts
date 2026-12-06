import { createSignal, onCleanup, onMount } from "solid-js"

export function useKeybindRecorder(options: {
  setShortcutsActive: (active: boolean) => void
  onKey: (id: string, event: KeyboardEvent) => void
}) {
  const [target, setTarget] = createSignal<string | null>(null)

  const stop = () => {
    if (target() === null) return
    setTarget(null)
    options.setShortcutsActive(true)
  }

  const toggle = (id: string) => {
    const same = target() === id
    stop()
    if (same) return
    setTarget(id)
    options.setShortcutsActive(false)
  }

  const swallow = (event: KeyboardEvent) => {
    const id = target()
    if (id === null) return
    event.preventDefault()
    event.stopPropagation()
    event.stopImmediatePropagation()
    options.onKey(id, event)
  }

  onMount(() => document.addEventListener("keydown", swallow, true))
  onCleanup(() => {
    document.removeEventListener("keydown", swallow, true)
    if (target() !== null) options.setShortcutsActive(true)
  })

  return { target, toggle, stop }
}
