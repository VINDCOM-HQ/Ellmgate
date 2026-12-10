import type { MessageBlock, SessionMessage, ToolCallBlock } from "@ellmgate-ai/sdk"

export const BREAKDOWN_KEYS = ["system", "conversation", "tool", "attachment", "other"] as const
export type BreakdownKey = (typeof BREAKDOWN_KEYS)[number]

type Measured = Exclude<BreakdownKey, "other">
export type Tally = Record<Measured, number>

export type BreakdownSegment = {
  key: BreakdownKey
  tokens: number
  width: number
  percent: string
}

const CHARS_PER_TOKEN = 4
const TOOL_ARG_WEIGHT = 16
const EMPTY_TALLY: Tally = { system: 0, conversation: 0, tool: 0, attachment: 0 }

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

const blockSize = (block: MessageBlock): Partial<Tally> => {
  switch (block.type) {
    case "text":
    case "reasoning":
      return { conversation: block.text.length }
    case "agent_mention":
      return { conversation: block.mention?.value.length ?? 0 }
    case "attachment":
      return { attachment: block.origin?.excerpt.value.length ?? 0 }
    case "tool_call":
      return { tool: toolCost(block) }
    default:
      return {}
  }
}

const addTally = (tally: Tally, extra: Partial<Tally>): Tally => ({
  system: tally.system + (extra.system ?? 0),
  conversation: tally.conversation + (extra.conversation ?? 0),
  tool: tally.tool + (extra.tool ?? 0),
  attachment: tally.attachment + (extra.attachment ?? 0),
})

export const tallyCharacters = (input: {
  systemPrompt: string | undefined
  messages: readonly SessionMessage[]
  blocksOf: (messageId: string) => readonly MessageBlock[]
}): Tally =>
  input.messages
    .flatMap((message) => input.blocksOf(message.id))
    .reduce((tally, block) => addTally(tally, blockSize(block)), {
      ...EMPTY_TALLY,
      system: input.systemPrompt?.length ?? 0,
    })

const asTokens = (tally: Tally): Tally => ({
  system: Math.ceil(tally.system / CHARS_PER_TOKEN),
  conversation: Math.ceil(tally.conversation / CHARS_PER_TOKEN),
  tool: Math.ceil(tally.tool / CHARS_PER_TOKEN),
  attachment: Math.ceil(tally.attachment / CHARS_PER_TOKEN),
})

const sumOf = (tally: Tally) => tally.system + tally.conversation + tally.tool + tally.attachment

const fitWithin = (tally: Tally, budget: number): Tally => {
  const ratio = budget / sumOf(tally)
  return {
    system: Math.floor(tally.system * ratio),
    conversation: Math.floor(tally.conversation * ratio),
    tool: Math.floor(tally.tool * ratio),
    attachment: Math.floor(tally.attachment * ratio),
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

export const latestSystemPrompt = (messages: readonly { systemPrompt?: string }[]): string | undefined => {
  const found = messages.toReversed().find((message) => !!message.systemPrompt)
  const trimmed = found?.systemPrompt?.trim()
  return trimmed || undefined
}
