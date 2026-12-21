import type { z } from "zod"
import type { zToolCallBlock } from "@ellmgate-ai/sdk/engine-zod"

export interface ModelChangeRef {
  sessionId: string
  messageId: string
  blockId: string
  fileIndex: number
}

export interface ModelChangeSummary extends ModelChangeRef {
  path: string
  label: string
  additions: number
  deletions: number
  change: "add" | "update" | "delete" | "move"
}

export type ModelChange = {
  summary: ModelChangeSummary
  contents: { patch: string } | { before: string; after: string }
}

type ToolBlock = z.infer<typeof zToolCallBlock>
type EditBlock = Pick<ToolBlock, "id" | "sessionId" | "messageId" | "toolName" | "executor" | "progress">

export function modelChangesForBlock(block: EditBlock): ModelChange[] {
  const { progress } = block
  if (block.executor !== "engine" || progress.status !== "succeeded" || progress.metadata?.kind !== block.toolName) return []

  const ref = { sessionId: block.sessionId, messageId: block.messageId, blockId: block.id }
  const { metadata } = progress
  if (metadata.kind === "apply_patch") {
    return metadata.files.flatMap((file, fileIndex) => {
      const path = file.movePath ?? file.filePath
      if (!path || (file.change === "update" && file.before === file.after)) return []
      return [{
        summary: { ...ref, fileIndex, path, label: file.relativePath || path, change: file.change, ...file.diffStats },
        contents: { before: file.before, after: file.after },
      }]
    })
  }

  if (metadata.kind !== "edit" && metadata.kind !== "write") return []
  if (!metadata.filePath || !metadata.diff || metadata.diffStats.additions + metadata.diffStats.deletions === 0) return []
  return [{
    summary: {
      ...ref,
      fileIndex: 0,
      path: metadata.filePath,
      label: progress.title || metadata.filePath,
      change: metadata.kind === "write" && !metadata.existed ? "add" : "update",
      ...metadata.diffStats,
    },
    contents: { patch: metadata.diff },
  }]
}
