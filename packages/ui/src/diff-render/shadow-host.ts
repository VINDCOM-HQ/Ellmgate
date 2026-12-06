import { onCleanup } from "solid-js"

const DIFF_HOST_TAG = "diffs-container"

export function diffShadowRoot(container: HTMLElement): ShadowRoot | undefined {
  const host = container.querySelector(DIFF_HOST_TAG)
  return host instanceof HTMLElement ? (host.shadowRoot ?? undefined) : undefined
}

export function syncHostScheme(container: HTMLElement): void {
  const host = container.querySelector(DIFF_HOST_TAG)
  if (!(host instanceof HTMLElement)) return
  const scheme = document.documentElement.dataset.colorScheme
  if (scheme === "dark" || scheme === "light") host.dataset.colorScheme = scheme
  else host.removeAttribute("data-color-scheme")
}

export function trackHostScheme(container: () => HTMLElement | undefined): void {
  if (typeof MutationObserver === "undefined") return
  const sync = () => {
    const element = container()
    if (element) syncHostScheme(element)
  }
  const watcher = new MutationObserver(sync)
  watcher.observe(document.documentElement, { attributes: true, attributeFilter: ["data-color-scheme"] })
  sync()
  onCleanup(() => watcher.disconnect())
}

function hasLines(root: ShadowRoot): boolean {
  return root.querySelector("[data-line]") !== null
}

export function afterLinesPaint(container: HTMLElement, done: () => void): () => void {
  let cancelled = false
  let quiet: number | undefined
  const observers: MutationObserver[] = []
  const finish = () => {
    if (cancelled) return
    cancelled = true
    observers.forEach((observer) => observer.disconnect())
    requestAnimationFrame(done)
  }
  const settle = () => {
    if (quiet !== undefined) cancelAnimationFrame(quiet)
    quiet = requestAnimationFrame(() => {
      quiet = requestAnimationFrame(finish)
    })
  }
  const watchShadow = (root: ShadowRoot) => {
    const observer = new MutationObserver(() => {
      if (hasLines(root)) settle()
    })
    observer.observe(root, { childList: true, subtree: true })
    observers.push(observer)
    if (hasLines(root)) settle()
  }

  const existing = diffShadowRoot(container)
  if (typeof MutationObserver === "undefined") {
    if (existing && hasLines(existing)) done()
    return () => undefined
  }
  if (existing) watchShadow(existing)
  else {
    const waitForHost = new MutationObserver(() => {
      const root = diffShadowRoot(container)
      if (!root) return
      waitForHost.disconnect()
      watchShadow(root)
    })
    waitForHost.observe(container, { childList: true, subtree: true })
    observers.push(waitForHost)
  }
  return () => {
    cancelled = true
    if (quiet !== undefined) cancelAnimationFrame(quiet)
    observers.forEach((observer) => observer.disconnect())
  }
}
