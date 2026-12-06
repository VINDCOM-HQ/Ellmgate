export type TranscriptBlock = { readonly type: string; readonly text?: unknown }

export type TranscriptMessage = {
  readonly role: string
  readonly blocks?: readonly TranscriptBlock[]
}

export function assistantText(messages: readonly TranscriptMessage[]): string {
  return messages
    .filter((message) => message.role === "assistant")
    .flatMap((message) => message.blocks ?? [])
    .flatMap((block) => (block.type === "text" && typeof block.text === "string" ? [block.text] : []))
    .join("\n")
}
