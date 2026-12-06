import type { AttachmentBlock, MessageBlock } from "@ellmgate-ai/sdk"
import type { FileSelection } from "@/context/files/file-store"
import { blankDraft, type ContentPart, type ImageAttachmentPart, type DraftParts } from "@/context/composer/draft-model"

export type Mention =
  | { kind: "file"; at: number; until: number; label: string; path: string; selection?: FileSelection }
  | { kind: "agent"; at: number; until: number; label: string; agent: string }

type RestoreOptions = { directory?: string; attachmentName?: string }

function primaryText(blocks: readonly MessageBlock[]): string {
  let chosen = ""
  for (const block of blocks) {
    if (block.type !== "text" || block.synthetic || block.ignored) continue
    if (block.text.length > chosen.length) chosen = block.text
  }
  return chosen
}

export function lineRangeFromUrl(url: string): FileSelection | undefined {
  const queryAt = url.indexOf("?")
  if (queryAt < 0) return undefined
  const search = new URLSearchParams(url.slice(queryAt + 1))
  const startLine = Number(search.get("start"))
  const endLine = Number(search.get("end"))
  if (!Number.isFinite(startLine) || !Number.isFinite(endLine)) return undefined
  return { startLine, endLine, startChar: 0, endChar: 0 }
}

export function relativeTo(directory: string | undefined, path: string): string {
  if (!directory) return path
  const withSlash = directory.endsWith("/") ? directory : `${directory}/`
  if (path.startsWith(withSlash)) return path.slice(withSlash.length)
  if (!path.startsWith(directory)) return path
  const rest = path.slice(directory.length)
  return rest.startsWith("/") ? rest.slice(1) : rest
}

function fileMentionPath(block: AttachmentBlock, label: string): string {
  if (label.startsWith("@")) return label.slice(1)
  const origin = block.origin
  if (origin && "path" in origin) return origin.path
  return label
}

function mentionFromBlock(block: MessageBlock, directory: string | undefined): Mention | undefined {
  if (block.type === "agent_mention") {
    if (!block.mention) return undefined
    const { start, end, value } = block.mention
    return { kind: "agent", at: start, until: end, label: value, agent: block.agentName }
  }
  if (block.type !== "attachment") return undefined
  const span = block.origin?.excerpt
  if (!span) return undefined
  return {
    kind: "file",
    at: span.start,
    until: span.end,
    label: span.value,
    path: relativeTo(directory, fileMentionPath(block, span.value)),
    selection: lineRangeFromUrl(block.url),
  }
}

function imageFromBlock(block: MessageBlock, fallbackName: string): ImageAttachmentPart | undefined {
  if (block.type !== "attachment" || block.origin?.excerpt) return undefined
  if (!block.url.startsWith("data:")) return undefined
  return {
    type: "image",
    id: block.id,
    filename: block.fileName ?? fallbackName,
    mime: block.mediaType,
    dataUrl: block.url,
  }
}

function byPosition(left: Mention, right: Mention) {
  return left.at - right.at || left.until - right.until
}

function locate(text: string, mention: Mention, from: number): number {
  const fits = mention.until <= text.length && mention.at >= from
  if (fits && text.slice(mention.at, mention.until) === mention.label) return mention.at
  return text.indexOf(mention.label, from)
}

function mentionPart(mention: Mention, at: number): ContentPart {
  const span = { content: mention.label, start: at, end: at + mention.label.length }
  if (mention.kind === "agent") return { type: "agent", name: mention.agent, ...span }
  return { type: "file", path: mention.path, selection: mention.selection, ...span }
}

export function weaveMentions(text: string, mentions: Mention[]): DraftParts {
  const woven: DraftParts = []
  const pushText = (from: number, to: number) => {
    if (to > from) woven.push({ type: "text", content: text.slice(from, to), start: from, end: to })
  }
  const consumed = [...mentions].sort(byPosition).reduce((offset, mention) => {
    if (!mention.label || mention.at < 0 || mention.until < mention.at) return offset
    const at = locate(text, mention, offset)
    if (at < 0) return offset
    pushText(offset, at)
    woven.push(mentionPart(mention, at))
    return at + mention.label.length
  }, 0)
  pushText(consumed, text.length)
  return woven.length > 0 ? woven : blankDraft()
}

export function draftFromMessageBlocks(blocks: readonly MessageBlock[], opts?: RestoreOptions): DraftParts {
  const text = primaryText(blocks)
  const fallbackName = opts?.attachmentName ?? "attachment"
  const mentions = blocks.flatMap((block) => mentionFromBlock(block, opts?.directory) ?? [])
  const images = blocks.flatMap((block) => imageFromBlock(block, fallbackName) ?? [])
  return [...weaveMentions(text, mentions), ...images]
}
