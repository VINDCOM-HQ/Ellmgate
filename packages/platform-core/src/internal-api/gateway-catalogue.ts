import z from "zod"
import { IntegrationAccessKey } from "../schemas/integration-access-key"
import { AgentPersona } from "../schemas/agent-persona"
import { RoutingRule } from "../schemas/routing-rule"
import { PluginManifest } from "../plugins/declarative/schema"
import { McpCredentialModeSchema, McpToolSeveritySchema } from "../schemas/mcp-server"
import { McpAnnotationTrustSchema } from "../schemas/mcp-tool-severity"
import { LlmConfig, ProviderAuthTypeSchema } from "../schemas/llm-config"
import { Policy } from "../schemas/policy"
import { PolicyRuleId } from "../schemas/policy-rule-id"
import { PolicySurface } from "../schemas/policy-surface"
import { PolicyBlock } from "../schemas/policy-block"
import { PolicyControlContract } from "../schemas/policy-control-contract"
import { InternalRoute } from "./route"

export namespace GatewayCatalogueApi {
  const name128 = z.string().min(1).max(128)

  export const Persona = z.strictObject({
    id: z.string().uuid(),
    name: z.string().min(1),
    description: z.string().nullable(),
    mode: z.string().nullable(),
    color: z.string().nullable(),
    systemPrompt: z.string(),
    enabled: z.boolean(),
    hidden: z.boolean(),
    model: RoutingRule.ModelRef.nullable(),
    modelStrategy: z.enum(AgentPersona.ModelStrategy.unwrap().options),
    routingRules: z.array(RoutingRule.Info),
    permission: AgentPersona.Permission,
  })
  export type Persona = z.infer<typeof Persona>
  export const PersonaResponse = z.strictObject({ data: Persona })

  export const PersonasQuery = z.strictObject({
    name: name128.optional(),
    selectable: z.literal("true").optional(),
  })
  export type PersonasQuery = z.infer<typeof PersonasQuery>
  export const PersonasResponse = z.strictObject({ data: z.array(Persona) })

  const MODEL_REF = /^[^,\s:]{1,128}:[^,\s]{1,256}$/
  export const UserModelsQuery = z.strictObject({
    allowedModelIds: z
      .string()
      .max(16_384)
      .refine(
        (value) => value.split(",").every((ref) => MODEL_REF.test(ref)),
        "Use providerId:modelId, comma separated",
      )
      .optional(),
  })
  export type UserModelsQuery = z.infer<typeof UserModelsQuery>

  export const DefaultPersonaQuery = z.strictObject({
    app: z.enum(["desktop", "tui", "vscode", "webui", "bots", "organisation"]).optional(),
  })

  export const SkillSummary = z.strictObject({
    name: z.string().min(1),
    description: z.string().nullable(),
    disabled: z.boolean(),
  })
  export const SkillsResponse = z.strictObject({ data: z.array(SkillSummary) })

  export const NamesRequest = (max: number) => z.strictObject({ names: z.array(name128).max(max) })
  export const IntegrationClientToolObservation = z.strictObject({
    toolNames: z
      .array(
        z
          .string()
          .min(1)
          .max(64)
          .refine((name) => !/[^A-Za-z0-9_-]/.test(name)),
      )
      .min(1)
      .max(64),
  })
  export const SkillsResolveRequest = NamesRequest(64)
  export const SkillsResolveResponse = z.strictObject({
    data: z.strictObject({
      skills: z.array(z.strictObject({ name: z.string().min(1), content: z.string() })),
      totalBytes: z.number().int().nonnegative(),
    }),
  })

  export const Command = z.strictObject({
    id: z.string().uuid(),
    name: z.string().min(1),
    template: z.string(),
    description: z.string().nullable(),
    agent: z.string().nullable(),
    model: z.string().nullable(),
  })
  export const CommandsResponse = z.strictObject({ data: z.array(Command) })

  export const DeclarativePluginSummary = z.strictObject({
    id: z.string().uuid(),
    name: z.string().min(1),
    description: z.string().nullable(),
    enabled: z.boolean(),
    tools: z.array(z.strictObject({ name: z.string().min(1), description: z.string() })),
  })
  export const DeclarativePluginsResponse = z.strictObject({ data: z.array(DeclarativePluginSummary) })

  export const DeclarativePluginsResolveRequest = NamesRequest(16)
  export const ResolvedDeclarativePlugin = z.strictObject({
    manifest: PluginManifest,
    secrets: z.record(z.string(), z.string()),
    allowedHosts: z.array(z.string()),
  })
  export type ResolvedDeclarativePlugin = z.infer<typeof ResolvedDeclarativePlugin>
  export const DeclarativePluginsResolveResponse = z.strictObject({
    data: z.strictObject({ plugins: z.array(ResolvedDeclarativePlugin) }),
  })

  export const McpServersResolveRequest = z.strictObject({
    names: IntegrationAccessKey.Update.shape.mcpServerNames.unwrap(),
  })
  export const MCP_TIMEOUT_MIN_MS = 1_000
  export const MCP_TIMEOUT_MAX_MS = 300_000
  const McpTimeoutMs = z.number().int().min(MCP_TIMEOUT_MIN_MS).max(MCP_TIMEOUT_MAX_MS)
  export const ResolvedMcpServer = z.strictObject({
    name: z.string().min(1),
    type: z.enum(["local", "remote", "sse"]),
    url: z.string().optional(),
    slug: z.string().min(1),
    mcpServerId: z.string().uuid(),
    credentialMode: McpCredentialModeSchema,
    command: z.array(z.string()),
    args: z.array(z.string()),
    env: z.record(z.string(), z.string()),
    headers: z.record(z.string(), z.string()),
    connectTimeoutMs: McpTimeoutMs,
    toolCallTimeoutMs: McpTimeoutMs,
    annotationTrust: McpAnnotationTrustSchema,
    capturePayloads: z.boolean(),
  })
  export const McpServersResolveResponse = z.strictObject({
    data: z.strictObject({ servers: z.array(ResolvedMcpServer) }),
  })

  export const McpAccessServer = z.strictObject({
    mcpServerId: z.string().uuid(),
    slug: z.string(),
    name: z.string(),
    credentialMode: McpCredentialModeSchema,
    allowedTools: z.array(z.string()),
    definitionHashes: z.record(z.string(), z.string()),
    unavailableReason: z
      .enum([
        "user_authorization_required",
        "credential_unavailable",
        "server_misconfigured",
        "server_unreachable",
        "excluded_by_governance",
      ])
      .nullable(),
  })
  export const McpAccessTool = z.strictObject({
    mcpServerId: z.string().uuid(),
    wireName: z.string().min(1),
    toolName: z.string().min(1),
    definitionHash: z.string(),
    severity: McpToolSeveritySchema,
  })
  export const McpAccessQuery = z.strictObject({
    personaName: z.string().trim().min(1).max(128).optional(),
    integrationAccessKeyId: z.string().uuid().optional(),
  })
  export type McpAccessQuery = z.infer<typeof McpAccessQuery>
  export const McpAccessResponse = z.strictObject({
    data: z.strictObject({
      policyVersion: z.string(),
      policySource: z.string(),
      principalStatus: z.enum(["active", "unknown", "disabled"]),
      servers: z.array(McpAccessServer),
      allowedTools: z.array(McpAccessTool),
    }),
  })

  function isHttpOrigin(value: string): boolean {
    try {
      return new URL(value).origin === value
    } catch {
      return false
    }
  }
  export const GatewayOrigin = z
    .url({ protocol: /^https?$/ })
    .refine(isHttpOrigin, { message: "gatewayUrl must be an http or https origin" })
  export const McpOauthClient = z.strictObject({
    id: z.string().uuid(),
    label: z.string(),
    issuer: z.string(),
    registrationMode: z.string().min(1),
    clientId: z.string(),
    tokenEndpointAuthMethod: z.string().min(1),
    cimdDocumentUrl: z.string().nullable(),
    redirectUri: z.string(),
    defaultScopes: z.array(z.string()),
    supportsRefreshToken: z.boolean(),
    enabled: z.boolean(),
    serverUrl: z.string(),
    mcpServerId: z.string().uuid(),
    clientSecret: z.string().min(1).optional(),
    gatewayUrl: GatewayOrigin,
  })
  const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/
  export const McpServerName = name128
    .refine((value) => value.trim() === value)
    .refine((value) => !CONTROL_CHARACTERS.test(value))
    .refine((value) => !value.includes("/") && !value.includes("\\") && !value.includes(".."))
  export const McpOauthClientsQuery = z.strictObject({ serverName: McpServerName })
  export const McpOauthClientsResponse = z.strictObject({ data: z.array(McpOauthClient).max(1) })

  export const ObservedCatalogueRequest = z.strictObject({
    observedByUserId: z.uuid(),
    protocolVersion: z.string().min(1).max(32).nullish(),
    serverInfo: z
      .looseObject({ name: z.string().optional(), version: z.string().optional(), title: z.string().optional() })
      .nullish(),
    instructions: z.string().nullish(),
    capabilities: z.record(z.string(), z.json()).nullish(),
    tools: z.array(z.json()).min(1),
  })
  const count = z.number().int().nonnegative()
  export const ObservedCatalogueStatus = z.enum(["pending", "synced", "error", "awaiting_credential"])
  export const ObservedCatalogue = z.strictObject({
    mcpServerId: z.uuid(),
    status: ObservedCatalogueStatus,
    catalogueVersion: count,
    catalogueHash: z.string().min(1).nullable(),
    protocolVersion: z.string().min(1).max(32),
    serverInfo: z.strictObject({
      name: z.string().nullable(),
      version: z.string().nullable(),
      title: z.string().nullable(),
    }),
    toolCount: count,
    approvedToolCount: count,
    blockedToolCount: count,
    pendingToolCount: count,
    driftedToolCount: count,
    lastSyncedAt: z.iso.datetime().nullable(),
  })
  export type ObservedCatalogue = z.infer<typeof ObservedCatalogue>
  export const ObservedCatalogueResponse = z.strictObject({ data: ObservedCatalogue })

  export const McpAllowlistResponse = z.strictObject({
    data: z.strictObject({
      empty: z.boolean(),
      policyVersion: z.string(),
      allowlistEntries: z.array(z.string()),
      blocklistEntries: z.array(z.string()).optional(),
    }),
  })

  export const ProviderCredentialQuery = z.strictObject({ modelId: z.string().min(1).max(255).optional() })

  export const ProviderCredentialResponse = z.strictObject({
    data: z.strictObject({
      apiKey: z.string().min(1),
      baseUrl: z.string().min(1).optional(),
      apiVersion: z.string().min(1).optional(),
      ollamaTransport: LlmConfig.OllamaTransport.optional(),
      ollamaContextTokens: LlmConfig.OllamaContextTokens.optional(),
      ollamaCaPem: z.string().max(16_384).optional(),
    }),
  })

  export const ModelInputModality = LlmConfig.InputModality
  export type ModelInputModality = z.infer<typeof ModelInputModality>
  const InputModalities = z.array(ModelInputModality).max(5)

  export const ModelOptions = z.strictObject(
    LlmConfig.ModelOptionsInput.pick({
      maxOutputTokens: true,
      temperatureMin: true,
      temperatureMax: true,
      temperatureDefault: true,
      topP: true,
      topK: true,
      stopSequences: true,
      frequencyPenalty: true,
      presencePenalty: true,
      seed: true,
      responseFormatPolicy: true,
      serviceTier: true,
      googleSafetySettings: true,
      mistralSafePrompt: true,
      cohereSafetyMode: true,
    }).shape,
  )
  export type ModelOptions = z.infer<typeof ModelOptions>

  export const UserModel = z.strictObject({
    providerId: z.string().min(1),
    modelId: z.string().min(1),
    inputModalities: InputModalities.optional(),
    reasoning: z.boolean().optional(),
    modelOptions: ModelOptions.optional(),
  })
  export const UserModelsResponse = z.strictObject({ data: z.array(UserModel) })

  export const AgentToolsQuery = z.strictObject({ personaName: z.string().trim().min(1).max(128).optional() })
  export const AgentToolPolicyRule = z.strictObject({
    ruleId: PolicyRuleId.Schema,
    permission: z.string().min(1),
    pattern: z.string(),
    action: Policy.Action,
  })
  export const AgentTool = z.strictObject({
    type: z.literal("function"),
    function: z.strictObject({
      name: z.string().min(1),
      description: z.string(),
      parameters: z.record(z.string(), z.json()),
    }),
    policyRules: z.array(AgentToolPolicyRule),
  })
  export const AgentToolsResponse = z.strictObject({ data: z.array(AgentTool) })

  export const ToolPolicyRule = PolicySurface.Rule
  export type ToolPolicyRule = z.infer<typeof ToolPolicyRule>
  export const ToolPolicy = z.strictObject({
    rules: z.array(ToolPolicyRule),
    controls: z.array(PolicyControlContract.StoredControl),
    policyBlock: PolicyBlock.Managed,
  })
  export type ToolPolicy = z.infer<typeof ToolPolicy>
  export const ToolPolicyResponse = z.strictObject({ data: ToolPolicy })

  export const AgentToolCallRequest = z.strictObject({
    tool: z.string().min(1).max(128),
    arguments: z.string().max(100_000).default(""),
    personaName: z.string().max(128).nullish(),
    providerId: z.string().max(128).nullish(),
    modelId: z.string().max(255).nullish(),
  })
  export const AgentToolCallResponse = z.strictObject({ data: z.strictObject({ output: z.string() }) })

  export const AgentTaskResolutionRequest = z.strictObject({
    arguments: z.string().min(1).max(100_000),
    personaName: z.string().trim().min(1).max(128),
    providerId: z.string().trim().min(1).max(128),
    modelId: z.string().trim().min(1).max(255),
  })
  export const AgentTaskPlan = z.strictObject({
    subagentType: z.string().min(1).max(128),
    systemPrompt: z.string().max(200_000),
    userContent: z.string().min(1).max(200_000),
  })
  export type AgentTaskPlan = z.infer<typeof AgentTaskPlan>
  export const AgentTaskResolutionResponse = z.strictObject({ data: AgentTaskPlan })

  export const ChatProviderModelLimit = z.strictObject({
    context: z.number().int().nonnegative(),
    output: z.number().int().nonnegative(),
  })
  export const ChatProviderModel = z.strictObject({
    id: z.string().min(1),
    name: z.string(),
    limit: ChatProviderModelLimit,
    inputModalities: InputModalities.optional(),
  })
  export const ChatProvider = z.strictObject({
    id: z.string().min(1),
    name: z.string(),
    models: z.record(z.string(), ChatProviderModel),
    defaultModelId: z.string().min(1),
    authType: ProviderAuthTypeSchema.nullable(),
  })
  export type ChatProvider = z.infer<typeof ChatProvider>
  export const ChatProvidersResponse = z.strictObject({ data: z.array(ChatProvider) })

  const gateway = (id: string, rest: Omit<InternalRoute.DefinitionInput, "id" | "caller" | "callee">) =>
    InternalRoute.define({ id: `gateway.${id}`, caller: "gateway", callee: "console", ...rest })

  export const routes = [
    gateway("personas.byId", {
      method: "GET",
      path: "/internal/v1/gateway/personas/{personaId}",
      response: PersonaResponse,
      responseKind: "json",
    }),
    gateway("personas.list", {
      method: "GET",
      path: "/internal/v1/gateway/personas",
      query: PersonasQuery,
      response: PersonasResponse,
      responseKind: "json",
    }),
    gateway("defaultPersona", {
      method: "GET",
      path: "/internal/v1/gateway/default-persona",
      query: DefaultPersonaQuery,
      response: PersonaResponse,
      responseKind: "json",
    }),
    gateway("skills.list", {
      method: "GET",
      path: "/internal/v1/gateway/skills",
      response: SkillsResponse,
      responseKind: "json",
    }),
    gateway("skills.resolve", {
      method: "POST",
      path: "/internal/v1/gateway/skills/resolutions",
      request: SkillsResolveRequest,
      response: SkillsResolveResponse,
      responseKind: "json",
    }),
    gateway("commands.list", {
      method: "GET",
      path: "/internal/v1/gateway/commands",
      response: CommandsResponse,
      responseKind: "json",
    }),
    gateway("declarativePlugins.list", {
      method: "GET",
      path: "/internal/v1/gateway/declarative-plugins",
      response: DeclarativePluginsResponse,
      responseKind: "json",
    }),
    gateway("declarativePlugins.resolve", {
      method: "POST",
      path: "/internal/v1/gateway/declarative-plugins/resolutions",
      request: DeclarativePluginsResolveRequest,
      response: DeclarativePluginsResolveResponse,
      responseKind: "json",
    }),
    gateway("mcpServers.resolve", {
      method: "POST",
      path: "/internal/v1/gateway/mcp-servers/resolutions",
      request: McpServersResolveRequest,
      response: McpServersResolveResponse,
      responseKind: "json",
    }),
    gateway("mcpServers.observedCatalogue", {
      method: "PUT",
      path: "/internal/v1/gateway/mcp-servers/{mcpServerId}/observed-catalogue",
      request: ObservedCatalogueRequest,
      response: ObservedCatalogueResponse,
      responseKind: "json",
    }),
    gateway("mcpAccess", {
      method: "GET",
      path: "/internal/v1/gateway/mcp-access",
      query: McpAccessQuery,
      response: McpAccessResponse,
      responseKind: "json",
    }),
    gateway("mcpOauthClients.list", {
      method: "GET",
      path: "/internal/v1/gateway/mcp-oauth-clients",
      query: McpOauthClientsQuery,
      response: McpOauthClientsResponse,
      responseKind: "json",
    }),
    gateway("integrationKeys.mcpAllowlist", {
      method: "GET",
      path: "/internal/v1/gateway/integration-access-keys/{keyId}/mcp-allowlist",
      query: z.strictObject({ capabilityKind: z.literal("client_function").optional() }),
      response: McpAllowlistResponse,
      responseKind: "json",
    }),
    gateway("integrationKeys.observedClientTools", {
      method: "POST",
      path: "/internal/v1/gateway/integration-access-keys/{keyId}/observed-client-tools",
      request: IntegrationClientToolObservation,
      responseKind: "empty",
    }),
    gateway("providers.credential", {
      method: "GET",
      path: "/internal/v1/gateway/providers/{providerId}/credential",
      query: ProviderCredentialQuery,
      response: ProviderCredentialResponse,
      responseKind: "json",
    }),
    gateway("users.models", {
      method: "GET",
      path: "/internal/v1/gateway/users/{userId}/models",
      query: UserModelsQuery,
      response: UserModelsResponse,
      responseKind: "json",
    }),
    gateway("users.chatProviders", {
      method: "GET",
      path: "/internal/v1/gateway/users/{userId}/chat-providers",
      response: ChatProvidersResponse,
      responseKind: "json",
    }),
    gateway("users.agentTools", {
      method: "GET",
      path: "/internal/v1/gateway/users/{userId}/agent-tools",
      query: AgentToolsQuery,
      response: AgentToolsResponse,
      responseKind: "json",
    }),
    gateway("users.toolPolicy", {
      method: "GET",
      path: "/internal/v1/gateway/users/{userId}/tool-policy",
      response: ToolPolicyResponse,
      responseKind: "json",
    }),
    gateway("users.agentTools.call", {
      method: "POST",
      path: "/internal/v1/gateway/users/{userId}/agent-tools/calls",
      request: AgentToolCallRequest,
      response: AgentToolCallResponse,
      responseKind: "json",
    }),
    gateway("users.agentTools.taskResolution", {
      method: "POST",
      path: "/internal/v1/gateway/users/{userId}/agent-tools/task-resolutions",
      request: AgentTaskResolutionRequest,
      response: AgentTaskResolutionResponse,
      responseKind: "json",
    }),
  ] as const
}
