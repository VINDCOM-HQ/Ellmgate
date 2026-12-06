export function dedupeMcpNames(names: readonly string[]): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  for (const name of names) {
    const trimmed = name.trim()
    if (!trimmed) continue
    const key = trimmed.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(trimmed)
  }
  return out
}

const WORD_CHARACTER = /[A-Za-z0-9_]/

function isWordCharacter(character: string | undefined): boolean {
  return character !== undefined && WORD_CHARACTER.test(character)
}

function mentionsWord(haystack: string, word: string): boolean {
  if (word.length === 0) return false
  let from = haystack.indexOf(word)
  while (from !== -1) {
    const before = haystack[from - 1]
    const after = haystack[from + word.length]
    const startsCleanly = !isWordCharacter(word[0]) || !isWordCharacter(before)
    const endsCleanly = !isWordCharacter(word[word.length - 1]) || !isWordCharacter(after)
    if (startsCleanly && endsCleanly) return true
    from = haystack.indexOf(word, from + 1)
  }
  return false
}

export function matchMcpNamesInPrompt(promptText: string, candidates: readonly string[]): string[] {
  const haystack = promptText.toLowerCase()
  const out: string[] = []
  const seen = new Set<string>()
  for (const name of candidates) {
    const key = name.toLowerCase()
    if (seen.has(key)) continue
    if (mentionsWord(haystack, key)) {
      seen.add(key)
      out.push(name)
    }
  }
  return out
}

export function resolveMcpNamesForSend(promptText: string, knownMcpNames: readonly string[]): string[] {
  return matchMcpNamesInPrompt(promptText, dedupeMcpNames(knownMcpNames))
}

export function mcpMentionHint(serverNames: readonly string[]): string | null {
  const names = dedupeMcpNames(serverNames)
  if (names.length < 2) return null
  return `Mention a server name in your message to use its tools: ${names.join(", ")}.`
}
