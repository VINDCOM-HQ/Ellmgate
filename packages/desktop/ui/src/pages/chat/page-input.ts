const EDITABLE_TAGS = new Set(["INPUT", "TEXTAREA", "SELECT", "BUTTON"])
const SCROLL_KEYS = new Set(["PageUp", "PageDown", "Home", "End"])

export type FocusSnapshot = {
  tagName: string
  editable: boolean
  guarded: boolean
}

export type KeyIntent = "ignore" | "blur-prompt" | "scroll-gesture" | "focus-prompt"

export const classifyPageKey = (input: {
  key: string
  modifier: boolean
  focus: FocusSnapshot | undefined
  focusIsPrompt: boolean
  dialogOpen: boolean
  blocked: boolean
}): KeyIntent => {
  const focus = input.focus
  if (focus && (focus.guarded || focus.editable || EDITABLE_TAGS.has(focus.tagName))) return "ignore"
  if (input.dialogOpen) return "ignore"
  if (input.focusIsPrompt) return input.key === "Escape" ? "blur-prompt" : "ignore"
  if (SCROLL_KEYS.has(input.key)) return "scroll-gesture"
  const printable = input.key.length === 1 && input.key !== "Unidentified"
  if (!printable || input.modifier || input.blocked) return "ignore"
  return "focus-prompt"
}

export const excerptLines = (text: string | undefined, from: number, to: number): string | undefined => {
  if (!text) return undefined
  const first = Math.max(1, Math.min(from, to))
  const last = Math.max(from, to)
  const picked = text.split("\n").slice(first - 1, last)
  if (picked.length === 0) return undefined
  return picked.slice(0, 2).join("\n")
}
