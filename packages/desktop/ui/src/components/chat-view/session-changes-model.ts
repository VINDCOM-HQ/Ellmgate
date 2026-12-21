import type { MessageBlock } from "@ellmgate-ai/sdk"

type Counts = { additions: number; deletions: number }

export type AppliedEdit = {
  id: string
  path: string
  diff: string
  contents?: { before: string; after: string }
  counts: Counts
}

export type ChangedFile = {
  path: string
  counts: Counts
  edits: AppliedEdit[]
}

export function appliedEdits(block: MessageBlock, sessionId: string): AppliedEdit[] {
  if (block.sessionId !== sessionId || block.type !== "tool_call" || block.progress.status !== "succeeded") return []
  const metadata = block.progress.metadata
  if (!metadata || block.executor !== "engine" || metadata.kind !== block.toolName) return []

  if (metadata.kind === "apply_patch") {
    return metadata.files.map((file, index) => ({
      id: `${block.id}:${index}`,
      path: file.movePath ?? file.filePath,
      diff: file.diff,
      counts: file.diffStats,
      contents: { before: file.before, after: file.after },
    }))
  }
  if (metadata.kind !== "edit" && metadata.kind !== "write") return []
  if (metadata.diffStats.additions === 0 && metadata.diffStats.deletions === 0 && (metadata.kind !== "write" || metadata.existed)) {
    return []
  }
  return [{ id: block.id, path: metadata.filePath, diff: metadata.diff, counts: metadata.diffStats }]
}

export function groupAppliedEdits(edits: readonly AppliedEdit[], directory: string): Map<string, ChangedFile> {
  const windows = /^[a-z]:[/\\]|^[/\\]{2}/i.test(directory)
  const normalize = (path: string) => windows ? path.replaceAll("\\", "/").toLowerCase() : path
  const root = normalize(directory).replace(/\/$/, "") + "/"
  const files = new Map<string, ChangedFile>()
  for (const edit of edits) {
    const key = normalize(edit.path)
    const path = directory && key.startsWith(root) ? edit.path.slice(root.length) : edit.path
    const previous = files.get(key)
    if (previous) {
      previous.edits.push(edit)
      previous.counts.additions += edit.counts.additions
      previous.counts.deletions += edit.counts.deletions
    } else {
      files.set(key, { path, edits: [edit], counts: { ...edit.counts } })
    }
  }
  return files
}
