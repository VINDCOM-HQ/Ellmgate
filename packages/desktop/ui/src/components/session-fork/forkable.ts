import { type Timestamp, timestampMillis } from "@ellmgate-ai/sdk"

export type ForkPoint = { id: string; text: string; time: string }

type MessageLike = { id: string; role: string; createdAt: Timestamp }
type BlockLike = { type: string; text?: string; synthetic?: boolean; ignored?: boolean }

export const PREVIEW_LENGTH = 200

export function promptText(blocks: readonly BlockLike[]) {
  const typed = blocks.find((block) => block.type === "text" && !block.synthetic && !block.ignored)
  return typed?.text
}

export function forkPoints(
  messages: readonly MessageLike[],
  blocksOf: (messageId: string) => readonly BlockLike[],
  formatTime: (created: Timestamp) => string,
): ForkPoint[] {
  return messages
    .filter((message) => message.role === "user")
    .flatMap((message) => {
      const text = promptText(blocksOf(message.id))
      if (text === undefined) return []
      return [
        {
          id: message.id,
          text: text.replaceAll("\n", " ").slice(0, PREVIEW_LENGTH),
          time: formatTime(message.createdAt),
        },
      ]
    })
    .toReversed()
}

export const shortTime = (created: Timestamp) =>
  new Date(timestampMillis(created)).toLocaleTimeString(undefined, { timeStyle: "short" })
