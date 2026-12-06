import type { z } from "zod"
import {
  zCreateSessionResponse,
  zListAgentProfilesResponse,
  zListMessagesResponse,
  zListSessionChangesResponse,
  zListSessionsResponse,
  zListSlashCommandsResponse,
} from "@ellmgate-ai/sdk/engine-zod"
import type { AgentSummary, ContextRef, SessionSummary } from "./protocol"

export type FileDiff = z.infer<typeof zListSessionChangesResponse>["data"][number]

export type MessagePage = z.infer<typeof zListMessagesResponse>

export function createdSessionId(raw: unknown): string | undefined {
  const parsed = zCreateSessionResponse.safeParse(raw)
  return parsed.success ? parsed.data.data.id : undefined
}

export function messagePageFrom(raw: unknown): MessagePage | undefined {
  const parsed = zListMessagesResponse.safeParse(raw)
  return parsed.success ? parsed.data : undefined
}

export function sessionSummariesFrom(raw: unknown): SessionSummary[] {
  const parsed = zListSessionsResponse.safeParse(raw)
  if (!parsed.success) return []
  return parsed.data.data
    .filter((entry) => entry.parentId === undefined)
    .map((entry) => ({ id: entry.id, title: entry.title || "Untitled session", updated: entry.updatedAt }))
}

export function mainAgentsFrom(raw: unknown): AgentSummary[] {
  const parsed = zListAgentProfilesResponse.safeParse(raw)
  if (!parsed.success) return []
  const visible = parsed.data.data.filter((entry) => entry.mode !== "subagent" && entry.hidden !== true)
  const ordered = [...visible.filter((entry) => entry.isDefault), ...visible.filter((entry) => !entry.isDefault)]
  return ordered.map((entry) => ({
    name: entry.name,
    description: entry.description,
    ...(entry.isDefault ? { isDefault: true } : {}),
  }))
}

export function engineCommandFrom(raw: unknown, name: string): string | undefined {
  const parsed = zListSlashCommandsResponse.safeParse(raw)
  if (!parsed.success) return undefined
  return parsed.data.data.find((entry) => entry.name.localeCompare(name, undefined, { sensitivity: "accent" }) === 0)
    ?.name
}

export function fileDiffsFrom(raw: unknown): FileDiff[] {
  const parsed = zListSessionChangesResponse.safeParse(raw)
  return parsed.success ? parsed.data.data : []
}

export function composePromptText(text: string, context: ContextRef[]): string {
  if (context.length === 0) return text
  const mentions = context
    .map((ref) => {
      const range = ref.startLine
        ? `#L${ref.startLine}${ref.endLine && ref.endLine !== ref.startLine ? `-${ref.endLine}` : ""}`
        : ""
      return `@${ref.path}${range}`
    })
    .join("\n")
  return `${text}\n\n${mentions}`
}

export function parseSlashInvocation(text: string): { name: string; arguments: string } | undefined {
  const trimmed = text.trim()
  if (!trimmed.startsWith("/")) return undefined
  const content = trimmed.slice(1)
  if (!content || content.startsWith("/")) return undefined
  const whitespace = content.search(/\s/)
  const separator = whitespace === -1 ? content.length : whitespace
  const name = content.slice(0, separator)
  if (!name || name.includes("/")) return undefined
  return { name, arguments: content.slice(separator).trimStart() }
}
