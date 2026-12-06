import { createEffect, createMemo, createSignal, on, type Accessor } from "solid-js"
import type { WebuiEnterpriseExtension } from "@vindcom/platform-core/enterprise-contracts/webui-extension"
import { createWebuiEnterpriseHost } from "@/context/webui-enterprise-host"
import type { useAdminChatModels } from "@/hooks/use-admin-chat-models"
import type { useChatAgents } from "@/hooks/use-chat-agents"
import { useManagedSkills } from "@/hooks/use-managed-skills"
import { useManagedCommands } from "@/hooks/use-managed-commands"
import { useMcpServers } from "@/hooks/use-mcp-servers"
import { useDeclarativePlugins } from "@/hooks/use-declarative-plugins"
import { mergeToolPreferences } from "@/utils/tool-preferences"
import { mcpMentionHint } from "@/utils/composer-mcp-names"
import type { PluginToolCommand } from "@/utils/plugin-slash"
import type { SlashMenuItem } from "@/components/slash-command-menu"
import { CommandTemplate } from "@vindcom/platform-core/commands/command-template"
import type { ManagedCommandRow } from "@/api/fetch-managed-commands"
import type { McpServerListItem } from "@/api/fetch-mcp-servers"
import type { DeclarativePluginListItem } from "@/api/fetch-declarative-plugins"
import type { WebuiPromptExtras } from "@/types/prompt-extras"
import type { ChatAgentOption } from "@/types/agent-persona"
import type { useGatewayChat } from "@/hooks/use-gateway-chat"
import {
  getSessionContextMetrics,
  resolveEffectiveModelSelection,
  resolveModelContextLimit,
} from "@/utils/session-context-metrics"
import {
  COMPOSER_STYLE_OPTIONS,
  type ComposerStyleValue,
  managedSkillsFromBootstrapConfig,
  systemPromptForComposerStyle,
  webSearchPolicyFromBootstrapConfig,
  type ManagedSkillListItem,
} from "@/utils/composer-prompt-extras"
import { useNavigate } from "@solidjs/router"
import type { EnterpriseConfigContextValue } from "@/context/enterprise-config"

export type ComposerCatalogueOptions = {
  gatewayUrl: string
  enterprise: EnterpriseConfigContextValue
  extension: Accessor<WebuiEnterpriseExtension | null>
  models: ReturnType<typeof useAdminChatModels>
  chatAgents: ReturnType<typeof useChatAgents>
  chat: ReturnType<typeof useGatewayChat>
}

export function useComposerCatalogue(options: ComposerCatalogueOptions) {
  const { gatewayUrl, enterprise, models, chatAgents, chat } = options
  const managedSkillsQuery = useManagedSkills(enterprise)
  const managedCommandsQuery = useManagedCommands(enterprise)
  const mcpServersQuery = useMcpServers(enterprise)
  const declarativePluginsQuery = useDeclarativePlugins(enterprise)

  const composerPrefsScope = () => enterprise?.state.user.email ?? "local"

  const [composerStyle, setComposerStyle] = createSignal<ComposerStyleValue>("normal")
  const [composerWebSearchEnabled, setComposerWebSearchEnabled] = createSignal(true)
  createEffect(
    on(
      () => [composerPrefsScope(), enterprise?.state.config] as const,
      ([scope]) => {
        const policy = webSearchPolicyFromBootstrapConfig(enterprise?.state.config as Record<string, unknown>)
        try {
          const wsk = `ellmgate:webui:composer:web-search:${scope}`
          const ws = localStorage.getItem(wsk)
          setComposerWebSearchEnabled(!(policy && !policy.enabled) && ws !== "0")
        } catch {
          setComposerWebSearchEnabled(!(policy && !policy.enabled))
        }
        try {
          const stk = `ellmgate:webui:composer:style:${scope}`
          const st = localStorage.getItem(stk)
          if (st && COMPOSER_STYLE_OPTIONS.some((o) => o.value === st)) {
            setComposerStyle(st as ComposerStyleValue)
          }
        } catch {}
      },
    ),
  )

  function persistComposerWebSearch(v: boolean) {
    try {
      localStorage.setItem(`ellmgate:webui:composer:web-search:${composerPrefsScope()}`, v ? "1" : "0")
    } catch {}
    setComposerWebSearchEnabled(v)
  }

  function persistComposerStyle(v: ComposerStyleValue) {
    try {
      localStorage.setItem(`ellmgate:webui:composer:style:${composerPrefsScope()}`, v)
    } catch {}
    setComposerStyle(v)
  }

  const webSearchPolicyView = createMemo(() =>
    webSearchPolicyFromBootstrapConfig(enterprise?.state.config as Record<string, unknown>),
  )

  const selectedAgentPermission = createMemo(() => {
    const sel = chatAgents.selection()
    const agents = agentListForComposer()
    if (!sel || !agents) return undefined
    const row = agents.find((agent) => agent.name === sel)
    return row?.permission as Record<string, string> | undefined
  })

  const chatModelDataSafe = createMemo(() => {
    const r = models.resource
    if (r.state === "errored") return undefined
    return r.latest ?? r()
  })

  const composerContextModelLabel = createMemo(() => {
    const sel = models.selection()
    if (!sel) return undefined
    const data = chatModelDataSafe()
    const bucket = data?.find((provider) => provider.id === sel.providerId)
    return bucket?.models[sel.modelId]?.name ?? sel.modelId
  })

  const composerContextModelTitle = createMemo(() => {
    const data = chatModelDataSafe()
    if (!data) return undefined
    return models.labelForSelection(data, models.selection())
  })

  const composerContextModelProviderId = createMemo(() => models.selection()?.providerId)

  const composerEffectiveModel = createMemo(() => {
    const data = chatModelDataSafe()
    return resolveEffectiveModelSelection(data ?? undefined, models.selection())
  })

  const composerContextLimit = createMemo(() => {
    const effective = composerEffectiveModel()
    const data = chatModelDataSafe()
    return resolveModelContextLimit(data ?? undefined, effective?.providerId, effective?.modelId)
  })

  const composerPromptTokens = createMemo(() => {
    const live = chat.livePromptTokens()
    if (live > 0) return live
    const rows = chat.messagesForDisplay()
    if (!rows || rows.length === 0) return 0
    const partsMap = new Map(rows.map((row) => [row.info.id, row.parts]))
    const messageInfos = rows.map((row) => row.info)
    return getSessionContextMetrics(messageInfos, partsMap, composerContextLimit()).promptTokens
  })

  function agentListForComposer() {
    const r = chatAgents.resource
    if (r.state === "errored") return undefined
    return (r.latest ?? r()) as ChatAgentOption[] | undefined
  }

  const bootstrapManagedSkills = createMemo(() =>
    managedSkillsFromBootstrapConfig(enterprise?.state.config as Record<string, unknown>),
  )

  const availableSkills = createMemo((): ManagedSkillListItem[] => {
    const r = managedSkillsQuery.resource
    const bootstrap = bootstrapManagedSkills()
    if (!enterprise) return bootstrap
    if (r.state === "errored") return bootstrap
    if (r.loading || r.state === "unresolved") return bootstrap
    const latest = r.latest as ManagedSkillListItem[] | undefined
    return Array.isArray(latest) ? latest : bootstrap
  })

  const availableMcpServers = createMemo((): McpServerListItem[] => {
    const r = mcpServersQuery.resource
    if (!enterprise) return []
    if (r.state === "errored") return []
    if (r.loading || r.state === "unresolved") return []
    const latest = r.latest as McpServerListItem[] | undefined
    return Array.isArray(latest) ? latest : []
  })

  const selectableMcpServerNames = createMemo((): string[] =>
    availableMcpServers()
      .filter((s) => s.authorisation === "ready")
      .map((s) => s.name),
  )

  const mcpComposerHint = createMemo(() => mcpMentionHint(selectableMcpServerNames()))

  const availablePlugins = createMemo((): DeclarativePluginListItem[] => {
    const r = declarativePluginsQuery.resource
    if (!enterprise) return []
    if (r.state === "errored") return []
    if (r.loading || r.state === "unresolved") return []
    const latest = r.latest as DeclarativePluginListItem[] | undefined
    return Array.isArray(latest) ? latest : []
  })

  const pluginToolCommands = createMemo<PluginToolCommand[]>(() =>
    availablePlugins().flatMap((plugin) =>
      (plugin.tools ?? []).map((tool) => ({
        name: tool.name,
        description: tool.description ?? null,
        pluginName: plugin.name,
      })),
    ),
  )

  const slashMenuItems = createMemo<SlashMenuItem[]>(() => {
    const commands = ((managedCommandsQuery.resource.latest as ManagedCommandRow[] | undefined) ?? []).map(
      (c): SlashMenuItem => ({
        kind: "command",
        name: c.name,
        description: c.description,
        usage: CommandTemplate.argumentUsage(c.template) || undefined,
      }),
    )
    const skills = availableSkills().map(
      (s): SlashMenuItem => ({ kind: "skill", name: s.name, description: s.description ?? null }),
    )
    const plugins = pluginToolCommands().map(
      (t): SlashMenuItem => ({ kind: "plugin", name: t.name, description: t.description ?? null }),
    )
    return [...commands, ...skills, ...plugins]
  })

  const navigateToRoute = useNavigate()

  const enterpriseHost = createWebuiEnterpriseHost({
    baseUrl: gatewayUrl,
    enterprise,
    navigate: (path) => navigateToRoute(path),
    selectedSessionId: () => chat.selectedSessionId(),
    personaPermission: () => selectedAgentPermission(),
    prefsScope: composerPrefsScope,
  })

  const extensionSidebarLinks = createMemo(() =>
    (options.extension()?.sidebarLinks ?? []).filter((link) => link.visible(enterpriseHost)),
  )

  const extensionToolsSection = () => options.extension()?.ComposerToolsSection
  const extensionIndicator = () => options.extension()?.ComposerIndicator

  function buildComposerPromptExtras(extraSkillNames: string[] = []): WebuiPromptExtras {
    const policy = webSearchPolicyView()
    const adminAllowsWebSearch = policy === undefined || policy.enabled
    const toolPreferences = mergeToolPreferences(
      adminAllowsWebSearch ? { web_search: composerWebSearchEnabled() } : {},
      options.extension()?.toolPreferences(enterpriseHost) ?? {},
    )
    const system = systemPromptForComposerStyle(composerStyle())
    const skills = Array.from(new Set(extraSkillNames))
    return {
      ...(Object.keys(toolPreferences).length > 0 ? { tool_preferences: toolPreferences } : {}),
      ...(system !== undefined ? { system } : {}),
      ...(skills.length > 0 ? { skill_names: skills } : {}),
    }
  }

  return {
    managedSkillsQuery,
    managedCommandsQuery,
    mcpServersQuery,
    declarativePluginsQuery,
    composerPrefsScope,
    composerStyle,
    setComposerStyle,
    composerWebSearchEnabled,
    setComposerWebSearchEnabled,
    persistComposerWebSearch,
    persistComposerStyle,
    webSearchPolicyView,
    selectedAgentPermission,
    chatModelDataSafe,
    composerContextModelLabel,
    composerContextModelTitle,
    composerContextModelProviderId,
    composerEffectiveModel,
    composerContextLimit,
    composerPromptTokens,
    agentListForComposer,
    bootstrapManagedSkills,
    availableSkills,
    availableMcpServers,
    selectableMcpServerNames,
    mcpComposerHint,
    availablePlugins,
    pluginToolCommands,
    slashMenuItems,
    navigateToRoute,
    enterpriseHost,
    extensionSidebarLinks,
    extensionToolsSection,
    extensionIndicator,
    buildComposerPromptExtras,
  }
}
