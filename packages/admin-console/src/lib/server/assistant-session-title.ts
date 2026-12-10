const TITLE_LIMIT = 60

const GREETING = /^(hey|hi|hello|help|thanks|thank you|ok|okay)[.!?\s]*$/i
const PAGE_QUESTION = /\bwhat page\b/i
const CAPABILITY_QUESTION = /\bwhat (else )?can you\b/i

function normalize(text: string | undefined): string {
  return (text ?? "").replace(/\s+/g, " ").trim()
}

function firstSentence(text: string | undefined): string {
  const line = normalize(text)
  if (!line) return ""
  const parts = line
    .split(/(?<=[.!?])\s+/)
    .map((part) => part.trim())
    .filter(Boolean)
  const useful = parts.find((part) => !GREETING.test(part))
  return useful ?? parts[0] ?? ""
}

function clip(text: string): string {
  const line = normalize(text)
  if (line.length <= TITLE_LIMIT) return line
  const cut = line.slice(0, TITLE_LIMIT - 1)
  const space = cut.lastIndexOf(" ")
  return `${(space > 24 ? cut.slice(0, space) : cut).trimEnd()}…`
}

function phrase(text: string): string {
  let line = text.replace(/^(hey|hi|hello)[!,.\s]+/i, "")
  line = line.replace(/^i can help you (understand |with )?/i, "")
  line = line.replace(/^you(?:'|’)re on\s+/i, "On ")
  line = line.replace(/^(can you|could you|would you|please)\s+/i, "")
  line = line.replace(/[?!.]+$/g, "").trim()
  if (!line) return ""
  return clip(line.charAt(0).toUpperCase() + line.slice(1))
}

export function describeChat(userText: string | undefined, assistantText?: string): string | undefined {
  const ask = normalize(userText)
  const answer = firstSentence(assistantText)
  if (!ask && !answer) return undefined
  if (PAGE_QUESTION.test(ask)) return "Which page is open"
  if (CAPABILITY_QUESTION.test(ask)) {
    const fromAnswer = phrase(answer)
    return fromAnswer || "What the assistant can check"
  }
  if (GREETING.test(ask)) {
    const fromAnswer = phrase(answer)
    return fromAnswer || "Greeting"
  }
  const fromAsk = phrase(ask)
  if (fromAsk) return fromAsk
  const fromAnswer = phrase(answer)
  return fromAnswer || undefined
}

export function isAutomaticTitle(stored: string, userText: string | undefined, assistantText?: string): boolean {
  const trimmed = stored.trim()
  if (trimmed === "Console assistant" || trimmed === "New chat") return true
  const ask = normalize(userText)
  if (ask && (trimmed === ask || trimmed === ask.slice(0, 80))) return true
  const described = describeChat(userText)
  return described !== undefined && trimmed === described
}
