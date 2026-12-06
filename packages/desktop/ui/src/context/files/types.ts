import type { WorkspaceFileContent } from "@ellmgate-ai/sdk"

type DiffSide = "additions" | "deletions"

export type FileSelection = { startLine: number; startChar: number; endLine: number; endChar: number }

export type SelectedLineRange = { start: number; end: number; side?: DiffSide; endSide?: DiffSide }

export type FileViewState = { scrollTop?: number; scrollLeft?: number; selectedLines?: SelectedLineRange | null }

type LoadStatus = { loaded?: boolean; loading?: boolean; error?: string }

export type FileState = LoadStatus & { path: string; name: string; content?: WorkspaceFileContent }

export const selectionFromLines = (range: SelectedLineRange): FileSelection => ({
  startLine: Math.min(range.start, range.end),
  startChar: 0,
  endLine: Math.max(range.start, range.end),
  endChar: 0,
})

export function orientSelection(range: SelectedLineRange): SelectedLineRange {
  const ascending = range.start <= range.end
  if (ascending) return range
  const headSide = range.side
  const tailSide = range.endSide ?? headSide
  const endSide = headSide === tailSide ? undefined : headSide
  return { ...range, start: range.end, end: range.start, side: tailSide, endSide }
}
