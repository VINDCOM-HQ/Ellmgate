import type { z } from "zod"
import { modelFileInput } from "@ellmgate-ai/sdk/model-file-input"
import {
  zCreateSessionResponse,
  zListAgentProfilesResponse,
  zListProvidersResponse,
  zEffectiveSettings,
  type zAgentProfile,
  type zModelRef,
  zListMessagesResponse,
  zListSessionChangesResponse,
  zListSessionsResponse,
  zListSlashCommandsResponse,
} from "@ellmgate-ai/sdk/engine-zod"
import { agentColorOf, type AgentSummary, type ContextRef, type SessionSummary } from "./protocol"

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

type ModelRef = z.infer<typeof zModelRef>
type AgentProfile = z.infer<typeof zAgentProfile>
type Providers = z.infer<typeof zListProvidersResponse>["data"]

function defaultCandidates(providers: Providers, configured: ModelRef | null | undefined): ModelRef[] {
  if (configured) return [configured]
  const provider = providers.find((entry) => entry.models.length > 0)
  if (!provider) return []
  if (provider.defaultModelId) return [{ providerId: provider.id, modelId: provider.defaultModelId }]
  return provider.models.map((model) => ({ providerId: provider.id, modelId: model.id }))
}

function agentFileInput(agent: AgentProfile, providers: Providers, defaultModels: ModelRef[]) {
  const targets = agent.modelStrategy === "routed"
    ? [...(agent.routingRules ?? []).map((rule) => rule.model), ...(agent.model ? [agent.model] : []), ...defaultModels]
    : agent.model ? [agent.model] : defaultModels
  const capabilities = targets.map((target) => {
    const hits = providers
      .filter((provider) => !target?.providerId || provider.id === target.providerId)
      .flatMap((provider) => provider.models.filter((model) => model.id === target?.modelId))
    return modelFileInput(hits.length === 1 ? hits[0]?.capabilities : undefined)
  })
  return {
    image: capabilities.length > 0 && capabilities.every((input) => input.image),
    pdf: capabilities.length > 0 && capabilities.every((input) => input.pdf),
  }
}

function colorOf(value: unknown): Pick<AgentSummary, "color"> {
  const color = agentColorOf(value)
  return color ? { color } : {}
}

export function mainAgentsFrom(raw: unknown, modelData?: { providers: unknown; settings: unknown }): AgentSummary[] {
  const parsed = zListAgentProfilesResponse.safeParse(raw)
  if (!parsed.success) return []
  const providers = zListProvidersResponse.safeParse(modelData?.providers)
  const settings = zEffectiveSettings.pick({ defaultModel: true }).safeParse(
    modelData?.settings && typeof modelData.settings === "object" && "data" in modelData.settings
      ? modelData.settings.data
      : undefined,
  )
  const defaults = defaultCandidates(providers.data?.data ?? [], settings.data?.defaultModel)
  const visible = parsed.data.data.filter((entry) => entry.mode !== "subagent" && entry.hidden !== true)
  const ordered = [...visible.filter((entry) => entry.isDefault), ...visible.filter((entry) => !entry.isDefault)]
  return ordered.map((entry) => ({
    name: entry.name,
    description: entry.description,
    ...colorOf(entry.color),
    ...(entry.isDefault ? { isDefault: true } : {}),
    ...(entry.improvementOffered === true ? { improvementOffered: true as const } : {}),
    ...(providers.success ? { fileInput: agentFileInput(entry, providers.data.data, defaults) } : {}),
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
