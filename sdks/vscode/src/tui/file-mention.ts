export type LineSpan = { readonly first: number; readonly last: number }

export type ZeroBasedSelection = {
  readonly isEmpty: boolean
  readonly start: { readonly line: number }
  readonly end: { readonly line: number }
}

export function spanOf(selection: ZeroBasedSelection): LineSpan | undefined {
  if (selection.isEmpty) return undefined
  return { first: selection.start.line + 1, last: selection.end.line + 1 }
}

function lineAnchor(span: LineSpan): string {
  return span.first === span.last ? `#L${span.first}` : `#L${span.first}-${span.last}`
}

export function fileMention(workspacePath: string, span?: LineSpan): string {
  return `@${workspacePath}${span ? lineAnchor(span) : ""}`
}
