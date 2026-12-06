import type { ChatCompletionBody, ClientAttachment, WireReasoningEffort } from "@/api/gateway-client"
import type { WebuiPromptExtras } from "@/types/prompt-extras"

export type TurnRequestInput = {
  modelId: string
  text: string
  agent?: string
  extras?: WebuiPromptExtras
  attachments?: ClientAttachment[]
  reasoningEffort?: WireReasoningEffort
}

function nonEmpty<T>(values: T[] | undefined): T[] | undefined {
  return values && values.length > 0 ? values : undefined
}

export function buildTurnRequest(input: TurnRequestInput): ChatCompletionBody {
  const { modelId, text, agent, extras, attachments, reasoningEffort } = input
  const system = extras?.system?.trim()
  const skillNames = nonEmpty(extras?.skill_names)
  const mcpNames = nonEmpty(extras?.mcp_names)
  const pluginNames = nonEmpty(extras?.declarative_plugin_names)
  const files = nonEmpty(attachments)
  const toolPreferences =
    extras?.tool_preferences && Object.keys(extras.tool_preferences).length > 0 ? extras.tool_preferences : undefined
  return {
    model: modelId,
    messages: [{ role: "user", content: text }],
    ...(reasoningEffort ? { reasoningEffort } : {}),
    ...(agent && agent.length > 0 ? { personaName: agent } : {}),
    ...(skillNames ? { skillNames } : {}),
    ...(mcpNames ? { mcpNames } : {}),
    ...(pluginNames ? { declarativePluginNames: pluginNames } : {}),
    ...(system && system.length > 0 ? { systemOverride: system } : {}),
    ...(toolPreferences ? { toolPreferences } : {}),
    ...(files ? { attachments: files } : {}),
  }
}
