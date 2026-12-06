import { onCleanup, onMount } from "solid-js"

export function routeExternalLinkClicks(openLink: (href: string) => unknown): void {
  const intercept = (event: MouseEvent) => {
    const anchor = event.target instanceof Element ? event.target.closest("a.external-link") : null
    if (!(anchor instanceof HTMLAnchorElement) || !anchor.href) return
    event.preventDefault()
    void openLink(anchor.href)
  }
  onMount(() => {
    document.addEventListener("click", intercept)
    onCleanup(() => document.removeEventListener("click", intercept))
  })
}
