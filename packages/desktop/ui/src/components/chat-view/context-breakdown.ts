import type { MessageBlock, SessionMessage, ToolCallBlock } from "@ellmgate-ai/sdk"

export const BREAKDOWN_KEYS = ["system", "user", "assistant", "tool", "other"] as const
export type BreakdownKey = (typeof BREAKDOWN_KEYS)[number]

type Measured = Exclude<BreakdownKey, "other">
type Tally = Record<Measured, number>

export type BreakdownSegment = {
  key: BreakdownKey
  tokens: number
  width: number
  percent: string
}

const CHARS_PER_TOKEN = 4
const TOOL_ARG_WEIGHT = 16

const toolCost = (call: ToolCallBlock): number => {
  const progress = call.progress
  const args = Object.keys(progress.input).length * TOOL_ARG_WEIGHT
  switch (progress.status) {
    case "queued":
      return args + progress.rawInput.length
    case "succeeded":
      return args + progress.output.length
    case "failed":
      return args + progress.errorMessage.length
    default:
      return args
  }
}

const promptBlockSize = (block: MessageBlock): number => {
  if (block.type === "text") return block.text.length
  if (block.type === "attachment") return block.origin?.excerpt.value.length ?? 0
  if (block.type === "agent_mention") return block.mention?.value.length ?? 0
  return 0
}

const replyBlockSize = (block: MessageBlock): { assistant: number; tool: number } => {
  if (block.type === "text" || block.type === "reasoning") return { assistant: block.text.length, tool: 0 }
  if (block.type === "tool_call") return { assistant: 0, tool: toolCost(block) }
  return { assistant: 0, tool: 0 }
}

export const tallyCharacters = (input: {
  systemPrompt: string | undefined
  messages: readonly SessionMessage[]
  blocksOf: (messageId: string) => readonly MessageBlock[]
}): Tally =>
  input.messages.reduce<Tally>(
    (tally, message) => {
      const blocks = input.blocksOf(message.id)
      if (message.role === "user") {
        return { ...tally, user: tally.user + blocks.reduce((sum, block) => sum + promptBlockSize(block), 0) }
      }
      if (message.role !== "assistant") return tally
      return blocks.reduce((acc, block) => {
        const size = replyBlockSize(block)
        return { ...acc, assistant: acc.assistant + size.assistant, tool: acc.tool + size.tool }
      }, tally)
    },
    { system: input.systemPrompt?.length ?? 0, user: 0, assistant: 0, tool: 0 },
  )

const asTokens = (tally: Tally): Tally => ({
  system: Math.ceil(tally.system / CHARS_PER_TOKEN),
  user: Math.ceil(tally.user / CHARS_PER_TOKEN),
  assistant: Math.ceil(tally.assistant / CHARS_PER_TOKEN),
  tool: Math.ceil(tally.tool / CHARS_PER_TOKEN),
})

const sumOf = (tally: Tally) => tally.system + tally.user + tally.assistant + tally.tool

const fitWithin = (tally: Tally, budget: number): Tally => {
  const ratio = budget / sumOf(tally)
  return {
    system: Math.floor(tally.system * ratio),
    user: Math.floor(tally.user * ratio),
    assistant: Math.floor(tally.assistant * ratio),
    tool: Math.floor(tally.tool * ratio),
  }
}

const shareLabel = (share: number) => `${Math.round(share * 10) / 10}%`

export const splitInputTokens = (characters: Tally, inputTokens: number): BreakdownSegment[] => {
  if (!inputTokens) return []
  const estimate = asTokens(characters)
  const fitted = sumOf(estimate) <= inputTokens ? estimate : fitWithin(estimate, inputTokens)
  const amounts: Record<BreakdownKey, number> = { ...fitted, other: Math.max(0, inputTokens - sumOf(fitted)) }
  return BREAKDOWN_KEYS.filter((key) => amounts[key] > 0).map((key) => {
    const share = (amounts[key] / inputTokens) * 100
    return { key, tokens: amounts[key], width: share, percent: shareLabel(share) }
  })
}

export const roleCounts = (messages: readonly SessionMessage[]) => ({
  all: messages.length,
  user: messages.filter((message) => message.role === "user").length,
  assistant: messages.filter((message) => message.role === "assistant").length,
})

export const latestSystemPrompt = (messages: readonly { systemPrompt?: string }[]): string | undefined => {
  const found = [...messages].reverse().find((message) => !!message.systemPrompt)
  const trimmed = found?.systemPrompt?.trim()
  return trimmed || undefined
}
