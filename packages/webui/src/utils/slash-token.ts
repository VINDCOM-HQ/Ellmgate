export type SlashToken = {
  active: boolean
  query: string
  start: number
  end: number
}

const TOKEN = /^\/([a-zA-Z0-9_-]*)$/

export function slashTokenAtCaret(text: string, caret: number): SlashToken {
  const c = Math.max(0, Math.min(caret, text.length))
  const lineStart = text.lastIndexOf("\n", c - 1) + 1
  const before = text.slice(lineStart, c)
  const m = TOKEN.exec(before)
  if (!m) return { active: false, query: "", start: c, end: c }
  return { active: true, query: m[1] ?? "", start: lineStart, end: c }
}
