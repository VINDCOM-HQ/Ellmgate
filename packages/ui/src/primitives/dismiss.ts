import { onCleanup } from "solid-js"

export type DismissReason = "escape" | "outside"

export type DismissOptions = {
  readonly within: () => ReadonlyArray<HTMLElement | undefined>
  readonly onDismiss: (reason: DismissReason) => void
}

function containsNode(regions: ReadonlyArray<HTMLElement | undefined>, node: EventTarget | null): boolean {
  if (!(node instanceof Node)) return true
  return regions.some((region) => region?.contains(node) === true)
}

export function listenForDismiss(options: DismissOptions): void {
  const escape = (event: KeyboardEvent) => {
    if (event.key !== "Escape") return
    event.preventDefault()
    event.stopPropagation()
    options.onDismiss("escape")
  }
  const leave = (event: Event) => {
    if (containsNode(options.within(), event.target)) return
    options.onDismiss("outside")
  }
  window.addEventListener("keydown", escape, true)
  window.addEventListener("pointerdown", leave, true)
  window.addEventListener("focusin", leave, true)
  onCleanup(() => {
    window.removeEventListener("keydown", escape, true)
    window.removeEventListener("pointerdown", leave, true)
    window.removeEventListener("focusin", leave, true)
  })
}
