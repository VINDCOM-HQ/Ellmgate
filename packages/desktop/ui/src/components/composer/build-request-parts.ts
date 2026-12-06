import { fileNameOf } from "@ellmgate-ai/util/file-path"
import { Eid } from "@ellmgate-ai/util/eid"
import type { AgentMentionBlockInput, AttachmentBlockInput, MessageBlock, TextBlockInput } from "@ellmgate-ai/sdk"
import type { FileSelection } from "@/context/files/file-store"
import type {
  AgentPart,
  FileAttachmentPart,
  ImageAttachmentPart,
  KeyedContextItem,
  MediaAttachmentPart,
  DraftParts,
} from "@/context/composer/draft-model"

type WithId<T> = T & { id: string }
type RequestText = WithId<TextBlockInput & { type: "text" }>
type RequestFile = WithId<AttachmentBlockInput & { type: "attachment" }>
type RequestAgent = WithId<AgentMentionBlockInput & { type: "agent_mention" }>
export type RequestBlock = RequestText | RequestFile | RequestAgent

type BuildRequestPartsInput = {
  prompt: DraftParts
  context: KeyedContextItem[]
  images: ImageAttachmentPart[]
  media: MediaAttachmentPart[]
  text: string
  messageId: string
  sessionId: string
  sessionDirectory: string
}

const nextBlockId = () => Eid.mint("block")

export function resolveInDirectory(directory: string, path: string): string {
  if (path.startsWith("/")) return path
  return `${directory.replace(/\/$/, "")}/${path}`
}

export function fileUrl(absolutePath: string, selection?: FileSelection): string {
  const encoded = absolutePath.split("/").map(encodeURIComponent).join("/")
  const range = selection ? `?start=${selection.startLine}&end=${selection.endLine}` : ""
  return `file://${encoded}${range}`
}

export function describeCommentTarget(selection: FileSelection | undefined): string {
  if (!selection) return "this file"
  const first = Math.min(selection.startLine, selection.endLine)
  const last = Math.max(selection.startLine, selection.endLine)
  return first === last ? `line ${first}` : `lines ${first} through ${last}`
}

export function commentInstruction(path: string, selection: FileSelection | undefined, comment: string): string {
  return `The user made the following comment regarding ${describeCommentTarget(selection)} of ${path}: ${comment}`
}

function mentionedFile(directory: string, mention: FileAttachmentPart): RequestFile {
  const path = resolveInDirectory(directory, mention.path)
  return {
    id: nextBlockId(),
    type: "attachment",
    mediaType: "text/plain",
    url: fileUrl(path, mention.selection),
    fileName: fileNameOf(mention.path),
    origin: {
      type: "file",
      path,
      excerpt: { value: mention.content, start: mention.start, end: mention.end },
    },
  }
}

function mentionedAgent(mention: AgentPart): RequestAgent {
  return {
    id: nextBlockId(),
    type: "agent_mention",
    agentName: mention.name,
    mention: { value: mention.content, start: mention.start, end: mention.end },
  }
}

function contextBlocks(directory: string, items: KeyedContextItem[], alreadySent: string[]): RequestBlock[] {
  const sent = new Set(alreadySent)
  return items.flatMap((item): RequestBlock[] => {
    const url = fileUrl(resolveInDirectory(directory, item.path), item.selection)
    const note = item.comment?.trim()
    if (!note && sent.has(url)) return []
    sent.add(url)
    const attachment: RequestFile = {
      id: nextBlockId(),
      type: "attachment",
      mediaType: "text/plain",
      url,
      fileName: fileNameOf(item.path),
    }
    if (!note) return [attachment]
    const instruction: RequestText = {
      id: nextBlockId(),
      type: "text",
      text: commentInstruction(item.path, item.selection, note),
      synthetic: true,
    }
    return [instruction, attachment]
  })
}

function inlineData(attachment: ImageAttachmentPart | MediaAttachmentPart): RequestFile {
  return {
    id: nextBlockId(),
    type: "attachment",
    mediaType: attachment.mime,
    url: attachment.dataUrl,
    fileName: attachment.filename,
  }
}

export function optimisticBlock(block: RequestBlock, binding: { sessionId: string; messageId: string; order: number }) {
  const placed: MessageBlock = { ...block, ...binding }
  return placed
}

export function buildRequestParts(input: BuildRequestPartsInput) {
  const lead: RequestText = { id: nextBlockId(), type: "text", text: input.text }
  const files = input.prompt
    .filter((part): part is FileAttachmentPart => part.type === "file")
    .map((part) => mentionedFile(input.sessionDirectory, part))
  const agents = input.prompt.filter((part): part is AgentPart => part.type === "agent").map(mentionedAgent)
  const context = contextBlocks(
    input.sessionDirectory,
    input.context,
    files.map((block) => block.url),
  )
  const attachments = [...input.images, ...input.media].map(inlineData)

  const requestBlocks: RequestBlock[] = [lead, ...files, ...context, ...agents, ...attachments]
  return {
    requestBlocks,
    optimisticBlocks: requestBlocks.map((block, order) =>
      optimisticBlock(block, { sessionId: input.sessionId, messageId: input.messageId, order }),
    ),
  }
}
