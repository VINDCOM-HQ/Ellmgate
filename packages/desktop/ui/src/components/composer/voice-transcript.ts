import type { DraftParts, TextPart } from "@/context/composer/composer-draft"
import { promptLength } from "./history"

function lastContent(prompt: DraftParts) {
  return [...prompt].reverse().find((part) => "content" in part)?.content ?? ""
}

export function appendTextToPrompt(prompt: DraftParts, text: string): DraftParts {
  const transcript = text.trim()
  if (!transcript) return prompt

  const previousContent = lastContent(prompt)
  const separator = previousContent && !previousContent.endsWith(" ") ? " " : ""
  const addition = `${separator}${transcript}`
  const lastIndex = prompt.length - 1
  const lastPart = prompt[lastIndex]

  if (lastPart?.type === "text") {
    const content = `${lastPart.content}${addition}`
    return prompt.map((part, index) =>
      index === lastIndex ? { ...lastPart, content, end: lastPart.start + content.length } : part,
    )
  }

  const start = promptLength(prompt)
  const nextPart: TextPart = {
    type: "text",
    content: addition,
    start,
    end: start + addition.length,
  }
  return [...prompt, nextPart]
}
