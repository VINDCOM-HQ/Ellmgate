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

  function attachmentNoticeFor(files: readonly File[]): string | null {
    if (files.length === 0) return null
    const res = models.resource
    const providers = res.state === "errored" ? undefined : (res.latest ?? undefined)
    return unsupportedAttachmentNotice(
      files.map(inferMime),
      selectedModelInputModalities(providers, models.selection()),
    )
  }

  async function sendPromptText(
    text: string,
    opts: { files?: File[]; tag?: "voice-note"; onCommitted?: () => void } = {},
  ): Promise<{ ok: boolean; reply: string }> {
    if (health().state !== "ok" || chat.sending()) return { ok: false, reply: "" }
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
    if (!extra.ok) {
      chat.setFlowError(extra.error)
      return { ok: false, reply: "" }
    }
    chat.setFlowError(null)

    if (!chat.selectedSessionId()) {
      const id = await chat.createSession()
      if (!id) return { ok: false, reply: "" }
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
    if (ok) {
      const sid = chat.selectedSessionId()
      const reply = await captureFinalAssistantText(sid)
      return { ok: true, reply }
    }
    return { ok: false, reply: "" }
  }

  async function captureFinalAssistantText(sessionId: string | null | undefined): Promise<string> {
    if (!sessionId) return ""
    const deadline = Date.now() + 45_000
    while (Date.now() < deadline) {
      if (!chat.sending()) {
        const list = messageListSafe()
        if (!list) return ""
        for (let i = list.length - 1; i >= 0; i -= 1) {
          const row = list[i]
          if (row && messageRole(row.info) === "assistant") {
            return markdownSourceFromParts(row.parts)
          }
        }
        return ""
      }
      await new Promise((r) => setTimeout(r, 200))
    }
    return ""
  }

  return {
    sendPromptText,
    attachmentNoticeFor,
  }
}
