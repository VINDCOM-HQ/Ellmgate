import { iconSet } from "../components/display/icon-set"

export type CopyLabels = { readonly copy: string; readonly copied: string }

const COPIED_MS = 2000
const BLOCK = "prose-code"
const BUTTON = "prose-copy"

function glyph(name: "copy" | "check", slot: string): string {
  return `<span data-component="glyph" data-size="sm" data-slot="${slot}"><svg data-slot="glyph-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${iconSet[name]}</svg></span>`
}

function labelButton(button: HTMLButtonElement, labels: CopyLabels, copied: boolean) {
  const text = copied ? labels.copied : labels.copy
  button.toggleAttribute("data-copied", copied)
  button.setAttribute("aria-label", text)
  button.title = text
}

function copyButton(labels: CopyLabels): HTMLButtonElement {
  const button = document.createElement("button")
  button.type = "button"
  button.dataset.component = "icon-btn"
  button.dataset.variant = "secondary"
  button.dataset.size = "small"
  button.dataset.slot = BUTTON
  button.innerHTML = glyph("copy", "copy-glyph") + glyph("check", "copied-glyph")
  labelButton(button, labels, false)
  return button
}

export function wrapCodeBlocks(root: HTMLElement, labels: CopyLabels): void {
  for (const block of root.querySelectorAll("pre")) {
    const parent = block.parentElement
    if (!parent || parent.dataset.component === BLOCK) continue
    const frame = document.createElement("div")
    frame.dataset.component = BLOCK
    block.replaceWith(frame)
    frame.append(block, copyButton(labels))
  }
}

export function listenForCodeCopy(root: HTMLElement, labels: () => CopyLabels): () => void {
  const timers = new Map<HTMLButtonElement, ReturnType<typeof setTimeout>>()
  const onClick = async (event: MouseEvent) => {
    const target = event.target
    if (!(target instanceof Element)) return
    const button = target.closest<HTMLButtonElement>(`[data-slot="${BUTTON}"]`)
    const text = button?.closest(`[data-component="${BLOCK}"]`)?.querySelector("code")?.textContent
    if (!button || !text || !navigator.clipboard) return
    await navigator.clipboard.writeText(text)
    labelButton(button, labels(), true)
    clearTimeout(timers.get(button))
    timers.set(
      button,
      setTimeout(() => labelButton(button, labels(), false), COPIED_MS),
    )
  }
  root.addEventListener("click", onClick)
  return () => {
    root.removeEventListener("click", onClick)
    timers.forEach((timer) => clearTimeout(timer))
  }
}

type MermaidApi = { run(options: { nodes: HTMLElement[] }): Promise<void> }

let mermaidReady: Promise<MermaidApi> | undefined

function mermaid(): Promise<MermaidApi> {
  mermaidReady ??= import("mermaid").then((module) => {
    module.default.initialize({ startOnLoad: false, securityLevel: "strict", theme: "dark" })
    return module.default
  })
  return mermaidReady
}

export async function drawDiagrams(root: HTMLElement): Promise<void> {
  const pending = [...root.querySelectorAll<HTMLElement>("pre.mermaid[data-mermaid-src]")].filter(
    (node) => node.dataset.mermaidDone !== "1",
  )
  if (pending.length === 0) return
  pending.forEach((node) => {
    node.dataset.mermaidDone = "1"
  })
  try {
    await (await mermaid()).run({ nodes: pending })
  } catch {
    return
  }
}
