export type DismissReason = "escape" | "outside"

export function containedIn(node: unknown, regions: ReadonlyArray<HTMLElement | undefined>) {
  if (!(node instanceof Node)) return true
  return regions.some((region) => region?.contains(node) ?? false)
}

export function watchDismissal(input: {
  regions: () => ReadonlyArray<HTMLElement | undefined>
  hasContent: () => boolean
  dismiss: (reason: DismissReason) => void
  target?: Pick<Window, "addEventListener" | "removeEventListener">
}) {
  const target = input.target ?? window
  const onKey = (event: Event) => {
    if (!(event instanceof KeyboardEvent) || event.key !== "Escape") return
    input.dismiss("escape")
    event.preventDefault()
    event.stopPropagation()
  }
  const onPointer = (event: Event) => {
    if (!containedIn(event.target, input.regions())) input.dismiss("outside")
  }
  const onFocus = (event: Event) => {
    if (input.hasContent() && !containedIn(event.target, input.regions())) input.dismiss("outside")
  }
  const bindings: ReadonlyArray<readonly [string, EventListener]> = [
    ["keydown", onKey],
    ["pointerdown", onPointer],
    ["focusin", onFocus],
  ]
  bindings.forEach(([type, listener]) => target.addEventListener(type, listener, true))
  return () => bindings.forEach(([type, listener]) => target.removeEventListener(type, listener, true))
}
