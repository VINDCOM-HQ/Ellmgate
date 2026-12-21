import { iconSet } from "../components/display/icon-set"

export type CopyLabels = { readonly copy: string; readonly copied: string }

const COPIED_MS = 2000
const BLOCK = "prose-code"
const BUTTON = "prose-copy"
const RUN = "prose-run"
const MAX_COMMAND_BYTES = 8192
const runButtons = new WeakMap<HTMLElement, HTMLButtonElement>()

export type ShellLanguage = "shell" | "sh" | "bash" | "zsh" | "powershell"
export type TerminalCommand = { language: ShellLanguage; text: string }
export type TerminalAction = { label: string; run(command: TerminalCommand): void }

export function shellLanguage(language: string): ShellLanguage | undefined {
  switch (language.trim().toLowerCase().split(/\s+/, 1)[0]) {
    case "shellscript": case "shell": return "shell"
    case "sh": return "sh"
    case "bash": return "bash"
    case "zsh": return "zsh"
    case "ps1": case "pwsh": case "powershell": return "powershell"
  }
}

function commandFromBlock(frame: HTMLElement): TerminalCommand | undefined {
  const code = frame.querySelector("pre[data-shell-language] > code")
  const language = shellLanguage(code?.parentElement?.dataset.shellLanguage ?? "")
  const text = code?.textContent?.replace(/\r\n/g, "\n")
  if (!language || !text?.trim() || new TextEncoder().encode(text).length > MAX_COMMAND_BYTES) return
  for (const character of text) {
    const value = character.codePointAt(0)!
    if (value < 32 && value !== 9 && value !== 10 || value >= 127 && value <= 159 ||
      value >= 0x202a && value <= 0x202e || value >= 0x2066 && value <= 0x2069) return
  }
  return { language, text }
}

export function syncTerminalActions(root: HTMLElement, action: () => TerminalAction | undefined) {
  const current = action()
  for (const frame of root.querySelectorAll<HTMLElement>(`[data-component="${BLOCK}"]`)) {
    let button = runButtons.get(frame)
    frame.querySelectorAll(`[data-slot="${RUN}"]`).forEach((node) => {
      if (node !== button) node.remove()
    })
    const enabled = !!current && !!commandFromBlock(frame)
    frame.toggleAttribute("data-terminal-action", enabled)
    if (!enabled) {
      button?.remove()
      runButtons.delete(frame)
      continue
    }
    if (!button || button.parentElement !== frame) {
      button = document.createElement("button")
      button.type = "button"
      button.dataset.component = "btn"
      button.dataset.look = "outlined"
      button.dataset.size = "sm"
      button.dataset.slot = RUN
      button.addEventListener("click", (event) => {
        if (!event.isTrusted) return
        const command = commandFromBlock(frame)
        if (command) action()?.run(command)
      })
      runButtons.set(frame, button)
      frame.append(button)
    }
    button.textContent = current.label
  }
}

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
