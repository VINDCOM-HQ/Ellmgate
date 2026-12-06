export type AssistantTokenUsage = {
  input: number
  cacheRead: number
  cacheWrite: number
}

export function promptTokensFromUsage(usage: AssistantTokenUsage): number {
  return usage.input + usage.cacheRead + usage.cacheWrite
}

export function contextUsagePercent(promptTokens: number, contextLimit: number): number | null {
  if (contextLimit <= 0) return null
  return Math.min(100, Math.round((promptTokens / contextLimit) * 100))
}

export function formatTokenCount(value: number): string {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`
  if (value >= 1_000) return `${Math.round(value / 1_000)}k`
  return value.toLocaleString()
}

export function formatContextUsageLabel(promptTokens: number, contextLimit: number): string {
  const percent = contextUsagePercent(promptTokens, contextLimit)
  const contextLabel = formatTokenCount(contextLimit)
  if (percent === null) return `${formatTokenCount(promptTokens)} / ${contextLabel}`
  return `${percent}% · ${contextLabel}`
}

export function extractAssistantTokenUsage(info: Record<string, unknown> | undefined): AssistantTokenUsage | null {
  if (!info || info.role !== "assistant") return null
  const tokens = info.tokens as { input?: number; cache?: { read?: number; write?: number } } | undefined
  if (!tokens) return null
  return {
    input: tokens.input ?? 0,
    cacheRead: tokens.cache?.read ?? 0,
    cacheWrite: tokens.cache?.write ?? 0,
  }
}

export function promptTokensFromMessageInfo(info: Record<string, unknown> | undefined): number {
  const usage = extractAssistantTokenUsage(info)
  if (!usage) return 0
  return promptTokensFromUsage(usage)
}

export const COMPACTION_SUMMARY_PREFIX = "## Compaction Summary"

export function isCompactionSummaryContent(content: string): boolean {
  return content.trimStart().startsWith(COMPACTION_SUMMARY_PREFIX)
}
