import type { useAdminChatModels } from "@/hooks/use-admin-chat-models"
import type { useChatAgents } from "@/hooks/use-chat-agents"
import { expandSlashCommand } from "@/utils/slash-command"
import { extractSkillSelections } from "@/utils/skill-selection"
import { stripMcpLines } from "@/utils/mcp-selection"
import { resolveMcpNamesForSend } from "@/utils/composer-mcp-names"
import { resolvePluginNamesForSend } from "@/utils/composer-plugin-names"
import { expandPluginSlash } from "@/utils/plugin-slash"
import type { WebuiPromptExtras } from "@/types/prompt-extras"
import type { useGatewayChat } from "@/hooks/use-gateway-chat"
import { markdownSourceFromParts, messageRole } from "@/utils/message-text"
import { filesToPromptParts, inferMime, type PromptPartInput } from "@/utils/prompt-attachments"
import { selectedModelInputModalities, unsupportedAttachmentNotice } from "@/utils/model-attachment-support"
import type { EnterpriseConfigContextValue } from "@/context/enterprise-config"
import type { WebuiHealth } from "@/app-helpers"
import type { useComposerCatalogue } from "@/hooks/use-composer-catalogue"
import { WebuiSettings } from "@/config/runtime-settings"

export type PromptSendOptions = {
  enterprise: EnterpriseConfigContextValue
  models: ReturnType<typeof useAdminChatModels>
  chatAgents: ReturnType<typeof useChatAgents>
  chat: ReturnType<typeof useGatewayChat>
  catalogue: ReturnType<typeof useComposerCatalogue>
  health: () => WebuiHealth
  scrollLastMessageToTop: () => void
}

export function usePromptSend(options: PromptSendOptions) {
  const { enterprise, models, chatAgents, chat, health, scrollLastMessageToTop } = options
  const {
    managedCommandsQuery,
    availableSkills,
    selectableMcpServerNames,
    availablePlugins,
    pluginToolCommands,
    buildComposerPromptExtras,
  } = options.catalogue
  const messageListSafe = chat.messagesForDisplay

  function attachmentModalities() {
    const res = models.resource
    const providers = res.state === "errored" ? undefined : (res.latest ?? undefined)
    return selectedModelInputModalities(providers, models.selection())
  }

  function attachmentNoticeFor(files: readonly File[]): string | null {
    return files.length ? unsupportedAttachmentNotice(files.map(inferMime), attachmentModalities()) : null
  }

  async function sendPromptText(
    text: string,
    opts: { files?: File[]; tag?: "voice-note"; onCommitted?: () => void } = {},
  ): Promise<{ ok: boolean; reply: string }> {
    if (health().state !== "ok" || chat.sending()) return { ok: false, reply: "" }
    const initialSession = chat.selectedSessionId()
    const trimmed = text.trim()
    const files = opts.files ?? []
    if (!trimmed && files.length === 0) return { ok: false, reply: "" }

    const attachmentNotice = attachmentNoticeFor(files)
    if (attachmentNotice) {
      chat.setFlowError(attachmentNotice)
      return { ok: false, reply: "" }
    }

    const extra =
      files.length > 0 ? await filesToPromptParts(files) : { ok: true as const, parts: [] as PromptPartInput[] }
    if (chat.selectedSessionId() !== initialSession) return { ok: false, reply: "" }
    if (!extra.ok) {
      chat.setFlowError(extra.error)
      return { ok: false, reply: "" }
    }
    chat.setFlowError(null)

    if (!chat.selectedSessionId()) {
      const id = await chat.createSession()
      if (!id || chat.selectedSessionId() !== id) return { ok: false, reply: "" }
    }

    const sel = models.selection()
    const sendAdminModelIds = (() => {
      const v = WebuiSettings.read("VITE_ELLMGATE_WEBUI_USE_ADMIN_MODEL")
      if (v === "false" || v === "0") return false
      return true
    })()
    const model =
      enterprise && sel && sendAdminModelIds
        ? {
            providerId: sel.providerId.toLowerCase(),
            modelId: sel.modelId,
          }
        : undefined
    const agentName = chatAgents.selection() ?? undefined
    const names = files.map((f) => f.name)
    const commandsList =
      (managedCommandsQuery.resource.latest as
        | {
            name: string
            template: string
            description: string | null
            agent: string | null
            model: string | null
            id: string
          }[]
        | undefined) ?? []
    const expanded =
      opts.tag === "voice-note" ? { text: trimmed, command: null } : expandSlashCommand(trimmed, commandsList)
    const pluginSlash =
      opts.tag === "voice-note" || expanded.command ? null : expandPluginSlash(expanded.text, pluginToolCommands())
    const skillSelection =
      opts.tag === "voice-note" || expanded.command || pluginSlash
        ? { skillNames: [] as string[], text: pluginSlash ? pluginSlash.text : expanded.text }
        : extractSkillSelections(
            expanded.text,
            availableSkills().map((s) => s.name),
          )
    const promptBody = stripMcpLines(skillSelection.text)
    const promptText = promptBody.length > 0 ? promptBody : skillSelection.text
    const mcpNames = resolveMcpNamesForSend(promptText, selectableMcpServerNames())
    const pluginNames = resolvePluginNamesForSend(
      pluginSlash ? [pluginSlash.pluginName] : [],
      availablePlugins().map((p) => p.name),
    )
    const promptExtras: WebuiPromptExtras = {
      ...buildComposerPromptExtras(skillSelection.skillNames),
      ...(mcpNames.length > 0 ? { mcp_names: mcpNames } : {}),
      ...(pluginNames.length > 0 ? { declarative_plugin_names: pluginNames } : {}),
    }
    const effectiveAgent =
      expanded.command?.agent && expanded.command.agent.length > 0 ? expanded.command.agent : agentName
    const sessionId = chat.selectedSessionId()
    const precedingMessage = messageListSafe()?.at(-1)?.info.id
    const sendPromise = chat.sendPrompt(
      promptText,
      model,
      effectiveAgent,
      extra.parts,
      names,
      promptExtras,
      opts.onCommitted,
    )
    queueMicrotask(() => scrollLastMessageToTop())
    const ok = await sendPromise
    if (!ok || chat.selectedSessionId() !== sessionId) return { ok: false, reply: "" }
    const last = messageListSafe()?.at(-1)
    const reply =
      !chat.sending() && last && last.info.id !== precedingMessage && messageRole(last.info) === "assistant"
        ? markdownSourceFromParts(last.parts)
        : ""
    return { ok: true, reply }
  }

  return {
    sendPromptText,
    attachmentNoticeFor,
    attachmentModalities,
  }
}
