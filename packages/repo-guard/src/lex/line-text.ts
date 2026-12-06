export function lineEndOf(src: string, start: number): number {
  const newline = src.indexOf("\n", start)
  const end = newline === -1 ? src.length : newline
  return end > start && src[end - 1] === "\r" ? end - 1 : end
}

export function nextLineStart(src: string, start: number): number {
  const newline = src.indexOf("\n", start)
  return newline === -1 ? src.length : newline + 1
}

export type SourceLine = {
  readonly start: number
  readonly text: string
}

export function sourceLines(src: string): SourceLine[] {
  const lines: SourceLine[] = []
  for (let start = 0; start <= src.length; ) {
    const end = lineEndOf(src, start)
    lines.push({ start, text: src.slice(start, end) })
    const next = nextLineStart(src, start)
    if (next >= src.length) break
    start = next
  }
  return lines
}

export function indentOf(text: string): number {
  const match = /^ */.exec(text)
  return match ? match[0].length : 0
}

export function isBlank(text: string): boolean {
  return text.trim().length === 0
}
