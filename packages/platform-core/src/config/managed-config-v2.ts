import z from "zod"
import { ConfigSignature } from "@vindcom/platform-core/security/config-signature"
import { PluginManifest } from "@vindcom/platform-core/plugins/declarative/schema"
import { BUILT_IN_AGENTS, BUILT_IN_PRIMARY_AGENTS, semanticIssues } from "./managed-config-v2-rules"
import { ManagedConfigSections } from "./managed-config-v2-sections"
import { LicenseBlockedReason } from "@vindcom/platform-core/schemas/license-blocked-reason"
import { DocumentSettings } from "@vindcom/platform-core/schemas/document-settings"
import { LoggingSettings } from "@vindcom/platform-core/schemas/logging-settings"
import { AuditFingerprintWire } from "@vindcom/platform-core/security/audit-fingerprint-wire"
import { AuditRecording } from "@vindcom/platform-core/schemas/audit-recording"
import { PolicyControlContract } from "@vindcom/platform-core/schemas/policy-control-contract"
import { EngineContract } from "./engine-contract"
import { PolicyBlock } from "@vindcom/platform-core/schemas/policy-block"
import { PolicyRuleId } from "@vindcom/platform-core/schemas/policy-rule-id"
import { ElevatedExecution } from "@vindcom/platform-core/schemas/elevated-execution"
import { AgentHarness } from "@vindcom/platform-core/schemas/agent-harness"
import { ManagedConfigHarness } from "./managed-config-v2-harness"

export namespace ManagedConfigV2 {
  export const FORMAT_VERSION = 2 as const
  export const ENGINE_CONTRACT = EngineContract.CURRENT

  export const Sections = ManagedConfigSections

  export const BuiltInAgents = BUILT_IN_AGENTS
  export const BuiltInPrimaryAgents = BUILT_IN_PRIMARY_AGENTS

  export const RETIRED_KEYS = [
    "$schema",
    "configVersion",
    "autoApprovePermissions",
    "automationPolicy",
    "defaultAgent",
    "instructions",
    "permission",
    "permissionIntents",
    "tools",
    "experimental",
  ] as const

  export const IssueCode = z.enum([
    "engine_update_required",
    "config_format_unsupported",
    "not_an_object",
    "retired_key",
    "invalid_shape",
    "empty_value",
    "duplicate_name",
    "unknown_built_in_agent",
    "unknown_default_agent",
    "unknown_agent",
    "missing_model",
    "missing_routing_rules",
    "effort_out_of_range",
    "invalid_limit",
    "digest_mismatch",
  ])
  export type IssueCode = z.infer<typeof IssueCode>

  export type Issue = {
    readonly path: string
    readonly code: IssueCode
    readonly message: string
  }

  export type Result<T> =
    | { readonly success: true; readonly data: T }
    | { readonly success: false; readonly issues: readonly Issue[] }

  const Count = z.number().int().nonnegative()

  export const PermissionAction = z.enum(["allow", "deny", "ask", "ask_allow_session", "ask_every_time"])
  export type PermissionAction = z.infer<typeof PermissionAction>

  export const IntentKind = z.enum(["delete", "write", "read", "network", "env"])

  export const RuleId = PolicyRuleId.Schema

  export const PolicyRule = z.strictObject({
    ruleId: RuleId.optional(),
    permission: z.string(),
    pattern: z.string(),
    intent: IntentKind.optional(),
    pathPattern: z.string().optional(),
    recursive: z.boolean().optional(),
    force: z.boolean().optional(),
    urlPattern: z.string().optional(),
    envPattern: z.string().optional(),
    action: PermissionAction,
    onBlock: PolicyBlock.Mode.optional(),
  })
  export type PolicyRule = z.infer<typeof PolicyRule>

  export const ToolPermissionRule = PolicyRule.extend({ ruleId: RuleId })
  export type ToolPermissionRule = z.infer<typeof ToolPermissionRule>

  export const ModelRef = z.strictObject({ providerId: z.string().min(1), modelId: z.string().min(1) })
  export type ModelRef = z.infer<typeof ModelRef>

  export const RoutingConditionType = z.enum([
    "message_length",
    "file_count",
    "keyword_match",
    "agent_mode",
    "complexity_score",
  ])

  export const RoutingRule = z.strictObject({
    conditions: z.array(
      z.strictObject({
        type: RoutingConditionType,
        operator: z.enum(["lt", "lte", "gt", "gte", "eq", "matches"]),
        value: z.union([z.string(), z.number()]),
      }),
    ),
    model: ModelRef,
    priority: Count,
    label: z.string().optional(),
  })

  export const AgentRole = z.enum(["primary", "subagent", "any"])
  export type AgentRole = z.infer<typeof AgentRole>

  export const ClientApp = AgentHarness.ClientApp
  export type ClientApp = z.infer<typeof ClientApp>

  export const Harness = ManagedConfigHarness

  export const Persona = z.strictObject({
    name: z.string(),
    description: z.string().optional(),
    specialty: z.string().optional(),
    role: AgentRole,
    prompt: z.string(),
    color: z.string().optional(),
    hidden: z.boolean().optional(),
    modelStrategy: z.enum(["inherit", "user_choice", "fixed", "routed"]),
    model: ModelRef.optional(),
    routingRules: z.array(RoutingRule),
    permissions: z.array(PolicyRule),
    harness: Harness.Definition.optional(),
    apps: Harness.ClientApps.optional(),
  })
  export type Persona = z.infer<typeof Persona>

  export const DefaultAgents = z.strictObject({
    desktop: z.string().optional(),
    tui: z.string().optional(),
    vscode: z.string().optional(),
    webui: z.string().optional(),
    bots: z.string().optional(),
    fallback: z.string().optional(),
  })
  export type DefaultAgents = z.infer<typeof DefaultAgents>

  export const EFFORT_LEVELS = ["off", "low", "medium", "high", "max"] as const

  export const EffortPolicy = z.strictObject({
    maxEffort: z.enum(EFFORT_LEVELS),
    defaultEffort: z.enum(["auto", ...EFFORT_LEVELS]),
    allowAuto: z.boolean(),
  })
  export type EffortPolicy = z.infer<typeof EffortPolicy>

  export const ApprovedModel = z.strictObject({
    providerId: z.string(),
    modelId: z.string(),
    reasoning: z.boolean(),
    limit: z.strictObject({ context: Count, output: Count, input: Count.optional() }).optional(),
  })

  export const ProviderDefault = z.strictObject({ providerId: z.string(), modelId: z.string() })
  export type ProviderDefault = z.infer<typeof ProviderDefault>

  export const Command = z.strictObject({
    name: z.string(),
    prompt: z.string(),
    description: z.string().optional(),
    agent: z.string().optional(),
    model: z.string().optional(),
    runAsSubagent: z.boolean().optional(),
  })

  export const McpServer = z.strictObject({
    id: z.string(),
    name: z.string(),
    transport: z.enum(["http"]),
    url: z.string().optional(),
  })

  export const ManagedSkill = z.strictObject({ name: z.string(), description: z.string(), content: z.string() })

  export const DeclarativePlugin = z.strictObject({
    manifest: PluginManifest,
    secrets: z.record(z.string(), z.string()),
    allowedHosts: z.array(z.string()),
  })

  export const SessionTimeouts = z.strictObject({
    agentIdleTimeoutMinutes: z.number().int().positive(),
    agentAbsoluteTimeoutHours: z.number().int().positive(),
  })
  export type SessionTimeouts = z.infer<typeof SessionTimeouts>

  export const Body = z.strictObject({
    formatVersion: z.literal(FORMAT_VERSION),
    version: z.string(),
    requiredEngineContract: z.number().int().min(1).max(ENGINE_CONTRACT).optional(),
    licenseBlockedReason: LicenseBlockedReason.Schema.optional(),
    toolPermissions: z.array(ToolPermissionRule),
    controls: z.array(PolicyControlContract.StoredControl).optional(),
    approvedModels: z.array(ApprovedModel),
    providerDefaults: z.array(ProviderDefault),
    enabledProviders: z.array(z.string()),
    gateway: z.strictObject({ url: z.string().optional(), enabled: z.boolean().optional() }).optional(),
    personas: z.array(Persona),
    defaultAgents: DefaultAgents,
    disabledNativeAgents: z.array(z.string()),
    effortPolicy: EffortPolicy.optional(),
    mcpServers: z.array(McpServer),
    declarativePlugins: z.array(DeclarativePlugin),
    managedSkills: z.array(ManagedSkill),
    commands: z.array(Command),
    memory: Sections.Memory.optional(),
    memoryPolicy: Sections.MemoryPolicy.optional(),
    webSearch: Sections.WebSearch.optional(),
    usageLimits: z.array(Sections.UsageLimit),
    modelPricing: z.record(z.string(), Sections.ModelRates),
    security: Sections.Security.optional(),
    sandbox: Sections.Sandbox.optional(),
    advisor: Sections.Advisor.optional(),
    agentsMd: Sections.AgentsMd.optional(),
    sessionExports: Sections.SessionExports.optional(),
    sessionTimeouts: SessionTimeouts.optional(),
    configTtlHours: z.number().int().min(1).max(8760).optional(),
    networkProxy: Sections.NetworkProxy.optional(),
    logging: LoggingSettings.Managed.optional(),
    documents: DocumentSettings.Managed.optional(),
    auditFingerprint: AuditFingerprintWire.WireKey.optional(),
    auditRecording: AuditRecording.Managed.optional(),
    trustedCaCertificates: z.array(z.string()).optional(),
    policyBlock: PolicyBlock.Managed.optional(),
    elevatedExecution: ElevatedExecution.Managed.optional(),
    agentAvailability: Harness.AgentAvailability.optional(),
    subagentPolicy: Harness.SubagentPolicy.optional(),
    improvementPolicy: Harness.ImprovementPolicy.optional(),
    extensions: Sections.Extensions,
  })
  export type Body = z.infer<typeof Body>

  export const SessionAssuranceLevel = z.enum(["idp_auth_time", "engine_tracked", "unknown"])
  export type SessionAssuranceLevel = z.infer<typeof SessionAssuranceLevel>

  export const BootstrapTenant = z.strictObject({
    id: z.string().min(1),
    name: z.string(),
    enabled: z.boolean(),
    idpDirectoryId: z.string(),
    configTtlHours: z.number().int().positive(),
    configSigningPublicKey: z.strictObject({ kid: ConfigSignature.Kid, publicKey: ConfigSignature.PublicKeyB64 }),
    agentIdleTimeoutMinutes: z.number().int().positive(),
    agentAbsoluteTimeoutHours: z.number().int().positive(),
    agentSessionAssurance: SessionAssuranceLevel,
  })
  export type BootstrapTenant = z.infer<typeof BootstrapTenant>

  export const BootstrapBody = z.strictObject({
    tenant: BootstrapTenant,
    user: z.strictObject({
      id: z.string(),
      entraObjectId: z.string(),
      email: z.string(),
      displayName: z.string(),
      enabled: z.boolean(),
      roles: z.array(z.strictObject({ id: z.string(), name: z.string() })),
    }),
    config: Body,
  })
  export type BootstrapBody = z.infer<typeof BootstrapBody>

  const escapePointer = (segment: string) => segment.replaceAll("~", "~0").replaceAll("/", "~1")

  const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === "object" && value !== null && !Array.isArray(value)

  const failure = (issues: readonly Issue[]): Result<never> => ({ success: false, issues })

  function envelopeIssues(value: unknown, prefix: string): readonly Issue[] {
    if (!isRecord(value)) {
      return [{ path: prefix, code: "not_an_object", message: "managed config must be a JSON object" }]
    }
    const required = value.requiredEngineContract
    if (
      required !== undefined &&
      !(typeof required === "number" && Number.isInteger(required) && required >= 1 && required <= ENGINE_CONTRACT)
    ) {
      return [
        {
          path: `${prefix}/requiredEngineContract`,
          code: "engine_update_required",
          message: `managed config needs engine config contract above ${ENGINE_CONTRACT}`,
        },
      ]
    }
    if (value.formatVersion !== FORMAT_VERSION) {
      return [
        {
          path: `${prefix}/formatVersion`,
          code: "config_format_unsupported",
          message: `managed config formatVersion must be ${FORMAT_VERSION}`,
        },
      ]
    }
    return RETIRED_KEYS.filter((key) => Object.hasOwn(value, key)).map((key) => ({
      path: `${prefix}/${escapePointer(key)}`,
      code: "retired_key" as const,
      message: `${key} is not part of managed config v2`,
    }))
  }

  function shapeIssues(error: z.ZodError, prefix: string): readonly Issue[] {
    return error.issues.map((issue) => ({
      path: `${prefix}${issue.path.map((segment) => `/${escapePointer(String(segment))}`).join("")}`,
      code: "invalid_shape" as const,
      message: issue.message,
    }))
  }

  export function defaultAgentFor(defaults: DefaultAgents, client: ClientApp): string | undefined {
    return defaults[client] ?? defaults.fallback
  }

  export function acceptsSessionReply(action: PermissionAction): boolean {
    return action === "ask" || action === "ask_allow_session"
  }

  export function parse(input: unknown): Result<Body> {
    const envelope = envelopeIssues(input, "")
    if (envelope.length > 0) return failure(envelope)
    const parsed = Body.safeParse(input)
    if (!parsed.success) return failure(shapeIssues(parsed.error, ""))
    const semantic = semanticIssues(parsed.data, "")
    return semantic.length > 0 ? failure(semantic) : { success: true, data: parsed.data }
  }

  export function parseBootstrap(input: unknown): Result<BootstrapBody> {
    if (!isRecord(input)) return failure(envelopeIssues(input, ""))
    const envelope = envelopeIssues(input.config, "/config")
    if (envelope.length > 0) return failure(envelope)
    const parsed = BootstrapBody.safeParse(input)
    if (!parsed.success) return failure(shapeIssues(parsed.error, ""))
    const semantic = semanticIssues(parsed.data.config, "/config")
    return semantic.length > 0 ? failure(semantic) : { success: true, data: parsed.data }
  }
}
