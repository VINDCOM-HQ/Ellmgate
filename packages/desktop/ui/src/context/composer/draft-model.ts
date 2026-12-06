import { contentHash } from "@ellmgate-ai/util/content-hash"
import type { FileSelection } from "@/context/files/file-store"

type InlineSpan = {
  content: string
  start: number
  end: number
}

export type TextPart = InlineSpan & { type: "text" }

export type FileAttachmentPart = InlineSpan & {
  type: "file"
  path: string
  selection?: FileSelection
}

export type AgentPart = InlineSpan & {
  type: "agent"
  name: string
}

type BinaryAttachment = {
  id: string
  filename: string
  mime: string
  dataUrl: string
}

export type ImageAttachmentPart = BinaryAttachment & { type: "image" }

export type MediaAttachmentPart = BinaryAttachment & { type: "media" }

export type ContentPart = TextPart | FileAttachmentPart | AgentPart | ImageAttachmentPart | MediaAttachmentPart

export type DraftParts = Array<ContentPart>

type CommentOrigin = "review" | "file"

type FileTarget = { type: "file"; path: string; selection?: FileSelection }

type CommentLink = { comment?: string; commentID?: string; commentOrigin?: CommentOrigin }

export type ContextItem = FileTarget & CommentLink & { preview?: string }

export type FileContextItem = ContextItem

export type KeyedContextItem = ContextItem & { key: string }

export function blankDraft(): DraftParts {
  return [{ type: "text", content: "", start: 0, end: 0 }]
}

export const BLANK_DRAFT = blankDraft()

export function sameSelection(a?: FileSelection, b?: FileSelection): boolean {
  if (!a || !b) return a === b
  return (
    a.startLine === b.startLine && a.endLine === b.endLine && a.startChar === b.startChar && a.endChar === b.endChar
  )
}

function samePart(left: ContentPart, right: ContentPart): boolean {
  switch (left.type) {
    case "text":
      return right.type === "text" && right.content === left.content
    case "file":
      return right.type === "file" && right.path === left.path && sameSelection(left.selection, right.selection)
    case "agent":
      return right.type === "agent" && right.name === left.name
    case "image":
      return right.type === "image" && right.id === left.id
    case "media":
      return right.type === "media" && right.id === left.id
  }
}

export function sameDraft(left: DraftParts, right: DraftParts): boolean {
  return left.length === right.length && left.every((part, index) => samePart(part, right[index]))
}

export function copyPart(part: ContentPart): ContentPart {
  if (part.type !== "file") return { ...part }
  return { ...part, selection: part.selection ? { ...part.selection } : undefined }
}

export function cloneDraft(prompt: DraftParts): DraftParts {
  return prompt.map(copyPart)
}

export function promptText(prompt: DraftParts): string {
  return prompt.map((part) => ("content" in part ? part.content : "")).join("")
}

export function contextItemKey(item: ContextItem): string {
  const lines = `${item.selection?.startLine}:${item.selection?.endLine}`
  const base = `${item.type}:${item.path}:${lines}`
  if (item.commentID) return `${base}:c=${item.commentID}`
  const note = item.comment?.trim()
  if (!note) return base
  const fingerprint = contentHash(note) ?? note
  return `${base}:c=${fingerprint.slice(0, 8)}`
}
