import type {
  AttachmentBlock,
  MessageBlock,
  PromptMessage,
  ReplyMessage,
  SessionMessage,
  TextBlock,
  ToolCallBlock,
} from "@ellmgate-ai/sdk"
import { metadataOf } from "../tool-metadata"
import { toolStateMetadata } from "../tool-state"

export type BlocksOf = (messageId: string) => readonly MessageBlock[]
export type CallRef = { readonly messageId: string; readonly callId: string }

export function userMessageIndex(messages: readonly SessionMessage[], id: string): number {
  const index = messages.findIndex((message) => message.id === id)
  return messages[index]?.role === "user" ? index : -1
}

export function latestUserMessageId(messages: readonly SessionMessage[]): string | undefined {
  return messages.findLast((message) => message.role === "user")?.id
}

export function repliesAfter(messages: readonly SessionMessage[], index: number): ReplyMessage[] {
  const parent = messages[index]
  if (!parent) return []
  const replies: ReplyMessage[] = []
  for (const message of messages.slice(index + 1)) {
    if (message.role === "user") break
    if (message.role === "assistant" && message.parentId === parent.id) replies.push(message)
  }
  return replies
}

export function isAttachment(block: MessageBlock | undefined): block is AttachmentBlock {
  return block?.type === "attachment" && (block.mediaType.startsWith("image/") || block.mediaType === "application/pdf")
}

export function latestResponse(replies: readonly ReplyMessage[], blocksOf: BlocksOf) {
  for (const reply of [...replies].reverse()) {
    const block = blocksOf(reply.id).findLast((block): block is TextBlock =>
      block.type === "text" && !block.ignored && !block.synthetic && Boolean(block.text?.trim()),
    )
    if (block) return { block, agent: reply.agent?.trim() || undefined }
  }
  return undefined
}

export function turnThinking(replies: readonly ReplyMessage[], blocksOf: BlocksOf): string {
  return replies.flatMap((reply) => blocksOf(reply.id).flatMap((block) =>
    block.type === "reasoning" && block.text?.trim() ? [block.text] : [],
  )).join("\n\n")
}

export const isToolCall = (block: MessageBlock): block is ToolCallBlock & { type: "tool_call" } =>
  block.type === "tool_call"

export function hasToolSteps(messages: readonly SessionMessage[], blocksOf: BlocksOf): boolean {
  return messages.some((message) => blocksOf(message.id).some(isToolCall))
}

export function answeredQuestions(
  messages: readonly ReplyMessage[],
  blocksOf: BlocksOf,
): { block: ToolCallBlock & { type: "tool_call" }; message: ReplyMessage }[] {
  return messages.flatMap((message) =>
    blocksOf(message.id)
      .filter(isToolCall)
      .filter((block) => {
        const answers = metadataOf(toolStateMetadata(block.progress), "question")?.answers ?? []
        return block.toolName === "question" && answers.length > 0
      })
      .map((block) => ({ block, message })),
  )
}

export function shellCommandBlock(
  promptBlocks: readonly MessageBlock[],
  replies: readonly ReplyMessage[],
  blocksOf: BlocksOf,
): (ToolCallBlock & { type: "tool_call" }) | undefined {
  if (promptBlocks.length === 0 || !promptBlocks.every((block) => block.type === "text" && block.synthetic))
    return undefined
  const only = replies.length === 1 ? blocksOf(replies[0]?.id ?? "") : []
  const block = only.length === 1 ? only[0] : undefined
  return block?.type === "tool_call" && block.toolName === "bash" ? block : undefined
}

export function activityBlock(replies: readonly ReplyMessage[], blocksOf: BlocksOf): MessageBlock | undefined {
  return [...replies].reverse().flatMap((message) => [...blocksOf(message.id)].reverse())[0]
}

export function compactionTokenTotal(messages: readonly SessionMessage[]): number | undefined {
  for (const message of [...messages].reverse()) {
    if (message.role !== "assistant" || message.isSummary) continue
    const usage = message.usage
    if (!usage || usage.outputTokens <= 0) continue
    const total = usage.inputTokens + usage.cacheReadTokens + usage.cacheWriteTokens
    if (total > 0) return total
  }
  return undefined
}

export function visibleTurnBlocks(
  blocks: readonly MessageBlock[],
  options: { hideBlockId?: string; messageId: string; hiddenCalls: readonly CallRef[] },
): MessageBlock[] {
  return blocks.filter((block) => {
    if (block.type === "reasoning") return false
    if (options.hideBlockId && block.id === options.hideBlockId) return false
    if (block.type !== "tool_call") return true
    return !options.hiddenCalls.some((call) => call.messageId === options.messageId && call.callId === block.callId)
  })
}

export function isPrompt(message: SessionMessage | undefined): message is PromptMessage & { role: "user" } {
  return message?.role === "user"
}
