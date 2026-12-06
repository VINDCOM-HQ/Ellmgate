import { cloneDraft, blankDraft, sameDraft, promptText, type DraftParts } from "@/context/composer/draft-model"

export const MAX_HISTORY = 100

export const clonePromptParts = cloneDraft

export function promptLength(prompt: DraftParts): number {
  return promptText(prompt).length
}

function worthRemembering(prompt: DraftParts): boolean {
  if (promptText(prompt).trim()) return true
  return prompt.some((part) => part.type === "image")
}

export function prependHistoryEntry(entries: DraftParts[], prompt: DraftParts, max = MAX_HISTORY): DraftParts[] {
  if (!worthRemembering(prompt)) return entries
  const newest = entries[0]
  if (newest && sameDraft(newest, prompt)) return entries
  return [cloneDraft(prompt), ...entries].slice(0, max)
}

type HistoryNavInput = {
  direction: "up" | "down"
  entries: DraftParts[]
  historyIndex: number
  currentPrompt: DraftParts
  savedPrompt: DraftParts | null
}

type HistoryPosition = {
  historyIndex: number
  savedPrompt: DraftParts | null
}

type HistoryNavResult =
  | (HistoryPosition & { handled: false })
  | (HistoryPosition & { handled: true; prompt: DraftParts; cursor: "start" | "end" })

function stay(input: HistoryNavInput): HistoryNavResult {
  return { handled: false, historyIndex: input.historyIndex, savedPrompt: input.savedPrompt }
}

function olderEntry(input: HistoryNavInput): HistoryNavResult {
  const target = input.historyIndex + 1
  if (target >= input.entries.length) return stay(input)
  const savedPrompt = input.historyIndex < 0 ? cloneDraft(input.currentPrompt) : input.savedPrompt
  return { handled: true, historyIndex: target, savedPrompt, prompt: input.entries[target], cursor: "start" }
}

function newerEntry(input: HistoryNavInput): HistoryNavResult {
  if (input.historyIndex < 0) return stay(input)
  if (input.historyIndex === 0) {
    const restored = input.savedPrompt ?? blankDraft()
    return { handled: true, historyIndex: -1, savedPrompt: null, prompt: restored, cursor: "end" }
  }
  const target = input.historyIndex - 1
  return {
    handled: true,
    historyIndex: target,
    savedPrompt: input.savedPrompt,
    prompt: input.entries[target],
    cursor: "end",
  }
}

export function navigatePromptHistory(input: HistoryNavInput): HistoryNavResult {
  return input.direction === "up" ? olderEntry(input) : newerEntry(input)
}
