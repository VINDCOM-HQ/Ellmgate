import type { MessageBlock, SessionMessage, ToolCallBlock } from "@ellmgate-ai/sdk"

export interface SmartSuggestion {
  title: string
  command: string
}

export function generateSuggestions(
  messages: readonly SessionMessage[],
  blocks: Record<string, MessageBlock[] | undefined>,
): SmartSuggestion[] {
  const suggestions: SmartSuggestion[] = []
  const lastMessage = messages.at(-1)
  if (!lastMessage) return []

  const lastBlocks = blocks[lastMessage.id] ?? []
  const completedTools = lastBlocks
    .filter(
      (block): block is ToolCallBlock & { type: "tool_call" } =>
        block.type === "tool_call" && block.progress.status === "succeeded",
    )
    .map((block) => block.toolName)

  if (completedTools.some((t) => t === "edit" || t === "write" || t === "apply_patch")) {
    suggestions.push({ title: "Run tests", command: "Run the relevant tests for these changes" })
    suggestions.push({ title: "Git status", command: "git status" })
  }

  if (completedTools.some((t) => t === "grep" || t === "glob")) {
    suggestions.push({ title: "Read match", command: "Read the most relevant matching file" })
  }

  if (suggestions.length === 0 && messages.length > 1) {
    suggestions.push({ title: "Next steps", command: "What are the next steps?" })
  }

  return suggestions.slice(0, 3)
}
