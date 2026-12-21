import type { AgentProfile } from "@ellmgate-ai/sdk"
import type { ContentPart, DraftParts } from "@/context/composer/draft-model"
import { appendTextToPrompt } from "./voice-transcript"

export type PopoverTrigger = { kind: "at"; query: string } | { kind: "slash"; query: string }

const MENTION_AT_CARET = /(^|[^\p{L}\p{N}\p{M}_.%+-])@(\S*)$/u

export function detectPopoverTrigger(text: string, caret: number): PopoverTrigger | undefined {
  const mention = MENTION_AT_CARET.exec(text.slice(0, caret))
  if (mention) return { kind: "at", query: mention[2].replaceAll("\\", "/") }
  const command = /^\/(\S*)$/.exec(text)
  if (command) return { kind: "slash", query: command[1] }
  return undefined
}

export function mentionStart(text: string, caret: number): number | undefined {
  const mention = MENTION_AT_CARET.exec(text.slice(0, caret))
  return mention ? mention.index + mention[1].length : undefined
}

type HistoryKeyInput = {
  direction: "up" | "down"
  caret: number
  text: string
  length: number
  browsing: boolean
}

export function historyKeyAllowed(input: HistoryKeyInput): boolean {
  const empty = input.text.trim() === "" || input.length <= 1
  if (empty) return true
  const atStart = input.caret <= 0
  const atEnd = input.caret >= input.length
  const singleLineDraft = !input.text.includes("\n") && !input.browsing
  if (singleLineDraft) return true
  if (input.direction === "up") return atStart || (input.browsing && atEnd)
  return atEnd || (input.browsing && atStart)
}

export type WorkspaceLabel = { path: string; chatOnly: boolean; resolving: boolean; name: string }

const stripTrailingSlashes = (value: string) => value.replace(/\/+$/, "")

export function workspaceLabel(directory: string | undefined, home: string | undefined): WorkspaceLabel {
  const raw = directory ?? ""
  const path = raw.length > 1 ? stripTrailingSlashes(raw) : raw
  const resolving = path === ""
  const chatOnly = !resolving && (path === "/" || path === stripTrailingSlashes(home ?? ""))
  const name = path.split("/").filter(Boolean).pop() ?? path
  return { path, chatOnly, resolving, name }
}

export function orderedTabPaths<Tab>(
  tabs: Tab[],
  active: Tab | undefined,
  pathOf: (tab: Tab) => string | undefined,
): string[] {
  const ordered = active ? [active, ...tabs.filter((tab) => tab !== active)] : tabs
  const paths = ordered.flatMap((tab) => pathOf(tab) ?? [])
  return [...new Set(paths)]
}

export type VoiceNote = {
  transcript: string
  audio?: { filename: string; mime: string; dataUrl: string }
}

export function applyVoiceNote(prompt: DraftParts, note: VoiceNote, makeId: () => string): DraftParts | undefined {
  const transcript = note.transcript.trim()
  if (!transcript && !note.audio) return undefined
  const withText = transcript ? appendTextToPrompt(prompt, transcript) : prompt
  if (!note.audio) return withText
  const clip: ContentPart = {
    type: "media",
    id: makeId(),
    filename: note.audio.filename,
    mime: note.audio.mime,
    dataUrl: note.audio.dataUrl,
  }
  return [...withText, clip]
}

export function hasOnlyEmptyText(parts: DraftParts): boolean {
  const text = parts.map((part) => ("content" in part ? part.content : "")).join("")
  return text.replaceAll("\u200B", "").trim().length === 0 && parts.every((part) => part.type === "text")
}

export function countComments(items: readonly { comment?: string }[]): number {
  return items.reduce((total, item) => (item.comment?.trim() ? total + 1 : total), 0)
}

export function textOnlyPrompt(text: string): DraftParts {
  return [{ type: "text", content: text, start: 0, end: text.length }]
}

export type PrimaryAction = { kind: "stop"; type: "button" } | { kind: "send"; type: "submit" }

type ImproveInput = {
  readonly mode: "normal" | "shell"
  readonly working: boolean
  readonly agent: Pick<AgentProfile, "improvementOffered"> | undefined
  readonly topLevel: boolean
  readonly loopRunning: boolean
}

export function improveShown(input: ImproveInput): boolean {
  const offered = input.agent?.improvementOffered === true && input.topLevel && !input.loopRunning
  return offered && input.mode === "normal" && !input.working
}

export function sessionTopLevel(sessionId: string | undefined, session: { readonly parentId?: string } | undefined) {
  return sessionId === undefined || (session !== undefined && !session.parentId)
}

export function primaryAction(input: { working: boolean }): PrimaryAction {
  return input.working ? { kind: "stop", type: "button" } : { kind: "send", type: "submit" }
}
