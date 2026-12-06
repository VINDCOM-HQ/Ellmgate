import type { AgentMentionBlock, AttachmentBlock, MessageBlock, TextBlock } from "@ellmgate-ai/sdk"

export type MentionKind = "file" | "agent"
export type PromptSegment = { text: string; type?: MentionKind }
export type Mention = { start: number; end: number; kind: MentionKind }

export const isImageFile = (file: AttachmentBlock) => file.mediaType.startsWith("image/")
const opensInViewer = (file: AttachmentBlock) => isImageFile(file) || file.mediaType === "application/pdf"

const attachmentBlocks = (blocks: readonly MessageBlock[]) =>
  blocks.filter((block): block is AttachmentBlock & { type: "attachment" } => block.type === "attachment")
const agentBlocks = (blocks: readonly MessageBlock[]) =>
  blocks.filter((block): block is AgentMentionBlock & { type: "agent_mention" } => block.type === "agent_mention")

export function typedText(blocks: readonly MessageBlock[]): string {
  const typed = blocks.find((block): block is TextBlock & { type: "text" } => block.type === "text" && !block.synthetic)
  return typed?.text ?? ""
}

export function viewerAttachments(blocks: readonly MessageBlock[]): AttachmentBlock[] {
  return attachmentBlocks(blocks).filter(opensInViewer)
}

export function mentionsIn(blocks: readonly MessageBlock[]): Mention[] {
  const files = attachmentBlocks(blocks)
    .filter((file) => !opensInViewer(file))
    .flatMap((file): Mention[] => {
      const at = file.origin?.excerpt
      return at ? [{ start: at.start, end: at.end, kind: "file" }] : []
    })
  const agents = agentBlocks(blocks).flatMap((agent): Mention[] =>
    agent.mention ? [{ start: agent.mention.start, end: agent.mention.end, kind: "agent" }] : [],
  )
  return [...files, ...agents]
}

export function splitAtMentions(text: string, mentions: readonly Mention[]): PromptSegment[] {
  const byStart = [...mentions].sort((left, right) => left.start - right.start)
  const walked = byStart.reduce<{ at: number; pieces: PromptSegment[] }>(
    (state, mention) => {
      if (mention.start < state.at) return state
      const lead = mention.start > state.at ? [{ text: text.slice(state.at, mention.start) }] : []
      const marked = { text: text.slice(mention.start, mention.end), type: mention.kind }
      return { at: mention.end, pieces: [...state.pieces, ...lead, marked] }
    },
    { at: 0, pieces: [] },
  )
  return walked.at < text.length ? [...walked.pieces, { text: text.slice(walked.at) }] : walked.pieces
}
