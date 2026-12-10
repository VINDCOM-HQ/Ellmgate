import z from "zod"
import type { roleTable, tenantTable } from "#schema"
import { ManagedConfigV2 } from "@vindcom/platform-core/config/managed-config-v2"
import { EffortPolicy } from "@vindcom/platform-core/schemas/effort-policy"
import { AppDefaultAgents } from "@vindcom/platform-core/schemas/app-default-agents"
import { AdvisorConfig } from "@vindcom/platform-core/schemas/advisor-config"
import { LicenseBlockedReason } from "@vindcom/platform-core/schemas/license-blocked-reason"
import { env } from "#runtime-env"
import { ApiError } from "#lib/server/api-utils.ts"
import { logger } from "#lib/server/server-logger.ts"
import { toAgentDeclarativePlugins } from "#lib/server/agent-payload-credentials.ts"
import { buildSandboxEntriesForAgent } from "#lib/server/sandbox-entries.ts"
import { buildUsageLimits, buildModelPricing } from "#lib/server/agent-utils.ts"
import { callerToolRules } from "#lib/server/policy-scope.ts"
import { loadManagedPolicyBlock } from "#lib/server/policy-block-settings.ts"
import { resolveCallerControls, withControlRules } from "#lib/policy-controls/resolve.ts"
import { controlRuleId } from "#lib/server/policy-rule-ids.ts"
import { filterAgentCatalogModels } from "#lib/agent-catalog-model-utils.ts"
import { findModelLimit, getModelsDevData } from "#lib/server/models-dev.ts"
import { withModelLimit } from "#lib/server/model-limits.ts"
import { providerDefaults } from "#lib/server/provider-default-model.ts"
import { toAgentMemoryPayload } from "#lib/server/memory-config-store.ts"
import { loadAgentMemoryPolicy } from "#lib/server/memory-policy-store.ts"
import { deliverableSkills } from "#lib/server/managed-skill-delivery.ts"
import { toManagedMcpServer } from "#lib/server/mcp-utils.ts"
import { agentWebSearchFromRows, resolveManagedWebSearchPacks } from "#lib/server/web-search-managed.ts"
import { hasLicenseFeature, type EffectiveLicenseContext } from "#lib/server/license-features.ts"
import { buildLicensedAgentAdvisor, buildLicensedAgentSecurity } from "#lib/server/license-agent-config.ts"
import {
  collectEnterpriseAgentConfigSections,
  featureLicensedBy,
} from "#lib/server/enterprise-agent-config-sections.ts"
import { agentsMdSubjectDigest, toAgentsMdPayload, type EffectiveAgentsMd } from "#lib/server/agents-md/resolve.ts"
import { loadAgentSessionExportsBlock } from "#lib/server/session-export/policy.ts"
import { loadAgentNetworkProxy } from "#lib/server/network-proxy-settings.ts"
import { loadAgentLogging } from "#lib/server/logging-settings.ts"
import { loadAgentTrustedCertificates } from "#lib/server/network-trust-settings.ts"
import { computeConfigETag } from "#lib/server/config-etag.ts"
import { modelsWithUsableCredentials } from "#lib/provider-auth.ts"
import { organisationDefaultName } from "#lib/server/default-persona.ts"
import { SessionTimeoutPolicy } from "#lib/session-timeout-policy.ts"
import { loadAgentConfigSources, type AgentConfigSources } from "./managed-config-sources"
import { agentDocuments } from "./managed-config-documents"
import { loadAgentAuditFingerprint } from "./managed-config-audit-fingerprint"
import type { ResolvedAuditRecording } from "./managed-config-audit-recording"
import type { ResolvedElevatedExecution } from "#lib/server/elevated-execution/resolve.ts"
import {
  approvedModel,
  command,
  commandsForAgents,
  defaultAgents,
  switchedOffBuiltIns,
  effortPolicy,
  mcpServer,
  persona,
  toolPermissionRules,
  uniqueBy,
} from "./managed-config-mapping"
import { issuesValidationError } from "@vindcom/platform-core/http/api-error"

type Body = ManagedConfigV2.Body
type Section = Record<string, unknown>
type RoleRow = typeof roleTable.$inferSelect

export type AgentConfigCaller = {
  readonly tenant: typeof tenantTable.$inferSelect
  readonly user: { readonly id: string; readonly idpUserId: string | null } | undefined
  readonly idpUserId: string
  readonly matchedRoles: readonly RoleRow[]
  readonly licenseCtx: EffectiveLicenseContext
  readonly hostname: string | undefined
  readonly agentsMd: EffectiveAgentsMd | null
  readonly seedDefaults: boolean
  readonly auditRecording: ResolvedAuditRecording
  readonly elevatedExecution: ResolvedElevatedExecution
}

export type BuiltAgentConfig = { readonly body: Body; readonly etag: string }

const HostnameParam = z
  .string()
  .trim()
  .max(253)
  .regex(/^[A-Za-z0-9._-]*$/)
  .transform((value) => (value.length > 0 ? value : undefined))

export function agentHostnameParam(url: URL): string | undefined {
  const raw = url.searchParams.get("hostname")
  if (raw === null) return undefined
  const parsed = HostnameParam.safeParse(raw)
  if (!parsed.success) throw issuesValidationError(parsed.error)
  return parsed.data
}

const isSection = (value: unknown): value is Section =>
  typeof value === "object" && value !== null && !Array.isArray(value)

const reasons = (modelOptions: unknown): boolean => isSection(modelOptions) && modelOptions.reasoning === true

function rolePermission<T extends z.ZodType>(roles: readonly RoleRow[], key: string, schema: T): z.output<T>[] {
  return roles.flatMap((role) => {
    const value: unknown = isSection(role.permissions) ? role.permissions[key] : undefined
    if (value === undefined || value === null) return []
    const parsed = schema.safeParse(value)
    return parsed.success ? [parsed.data] : []
  })
}

function agentModels(sources: AgentConfigSources, matchedRoleIds: readonly string[]) {
  const usable = modelsWithUsableCredentials(sources.llmConfigs, (model) => model.providerConfig).filter((model) => {
    const allowed: readonly string[] = model.allowedRoleIds ?? []
    return allowed.length === 0 || allowed.some((id) => matchedRoleIds.includes(id))
  })
  return filterAgentCatalogModels(usable)
}

type ManagedExtras = {
  readonly enterprise: Awaited<ReturnType<typeof collectEnterpriseAgentConfigSections>>
  readonly webPacks: Awaited<ReturnType<typeof resolveManagedWebSearchPacks>>
}

async function managedExtras(tenantId: string, licenseCtx: EffectiveLicenseContext): Promise<ManagedExtras> {
  const [enterprise, webPacks] = await Promise.all([
    collectEnterpriseAgentConfigSections(tenantId, featureLicensedBy(licenseCtx)),
    resolveManagedWebSearchPacks(tenantId, hasLicenseFeature(licenseCtx, "webThreatFeeds")),
  ])
  return { enterprise, webPacks }
}

export function callerEtagPart(auditRecordingPart: string, elevatedExecutionPart: string): string {
  return elevatedExecutionPart === "" ? auditRecordingPart : `${auditRecordingPart}|${elevatedExecutionPart}`
}

function etagOf(
  tenantId: string,
  extras: ManagedExtras,
  agentsMd: EffectiveAgentsMd | null,
  auditRecording: ResolvedAuditRecording,
  elevatedExecutionPart = "",
): Promise<string> {
  return computeConfigETag(
    tenantId,
    extras.webPacks,
    agentsMdSubjectDigest(agentsMd),
    extras.enterprise.etagParts,
    callerEtagPart(auditRecording.etagPart, elevatedExecutionPart),
  )
}

export async function computeAgentConfigEtag(
  tenantId: string,
  licenseCtx: EffectiveLicenseContext,
  agentsMd: EffectiveAgentsMd | null,
  auditRecording: ResolvedAuditRecording,
  elevatedExecutionPart = "",
): Promise<string> {
  return etagOf(tenantId, await managedExtras(tenantId, licenseCtx), agentsMd, auditRecording, elevatedExecutionPart)
}

async function assemble(
  caller: AgentConfigCaller,
  sources: AgentConfigSources,
  extras: ManagedExtras,
  now: Date,
): Promise<Body> {
  const { tenant, licenseCtx, matchedRoles } = caller
  const { enterprise, webPacks } = extras
  const matchedRoleIds = matchedRoles.map((role) => role.id)
  const licensed = licenseCtx.licensed
  const models = agentModels(sources, matchedRoleIds)
  const modelsDevData = await getModelsDevData()
  const disabled = switchedOffBuiltIns(tenant.disabledNativeAgents ?? [], sources.personas)
  const personas = uniqueBy(
    sources.personas
      .filter((row) => row.enabled && row.name !== tenant.consoleAssistantPersonaName)
      .flatMap((row) => {
        const mapped = persona(row)
        return mapped ? [mapped] : []
      }),
    (entry) => entry.name,
  )
  const commands = uniqueBy(
    sources.commands.flatMap((row) => {
      const mapped = command(row)
      return mapped ? [mapped] : []
    }),
    (entry) => entry.name,
  )
  const approvedModels = licensed
    ? uniqueBy(
        models.flatMap((model) => {
          const mapped = approvedModel(
            withModelLimit(
              {
                providerId: model.providerId,
                modelId: model.modelId,
                reasoning: reasons(model.modelOptions),
              },
              findModelLimit(modelsDevData, model.providerId, model.modelId),
            ),
          )
          return mapped ? [mapped] : []
        }),
        (entry) => `${entry.providerId}/${entry.modelId}`,
      )
    : []
  const effort = rolePermission(matchedRoles, "effortPolicy", EffortPolicy.Managed)
  const policyBlock = await loadManagedPolicyBlock(tenant.id)
  const sandboxEntries = await buildSandboxEntriesForAgent({
    tenantId: tenant.id,
    userId: caller.user?.id,
    idpUserId: caller.user?.idpUserId ?? caller.idpUserId,
    matchedRoleIds,
    hostname: caller.hostname,
  })
  return {
    formatVersion: ManagedConfigV2.FORMAT_VERSION,
    requiredEngineContract: ManagedConfigV2.ENGINE_CONTRACT,
    version: tenant.updatedAt.toISOString(),
    licenseBlockedReason: licensed ? undefined : LicenseBlockedReason.forStatus(licenseCtx.status),
    toolPermissions: toolPermissionRules(
      callerToolRules(
        sources.toolPermissions,
        sources.policies.map((policy) =>
          withControlRules(policy, policyBlock, (controlId, index, rule) =>
            controlRuleId(policy.id, controlId, index, rule),
          ),
        ),
        {
          roleIds: matchedRoleIds,
          userId: caller.user?.id ?? null,
        },
      ),
    ),
    approvedModels,
    providerDefaults: providerDefaults(modelsDevData, approvedModels),
    enabledProviders: licensed ? [...new Set(approvedModels.map((model) => model.providerId))] : [],
    gateway: licensed ? { url: env().GATEWAY_URL, enabled: true } : undefined,
    personas,
    defaultAgents: defaultAgents(
      organisationDefaultName(tenant, sources.personas),
      AppDefaultAgents.stored(tenant.defaultAgents),
      personas,
      disabled,
    ),
    disabledNativeAgents: disabled,
    effortPolicy: effortPolicy(effort.length > 0 ? EffortPolicy.merge(effort) : undefined),
    mcpServers: uniqueBy(
      sources.mcpServers
        .filter((row) => row.enabled)
        .map(toManagedMcpServer)
        .flatMap((entry) => {
          const mapped = mcpServer(entry)
          return mapped ? [mapped] : []
        }),
      (entry) => entry.name,
    ),
    declarativePlugins: toAgentDeclarativePlugins(sources.declarativePlugins),
    managedSkills: uniqueBy(deliverableSkills(sources.skills, tenant.id), (skill) => skill.name.toLowerCase()).map(
      (skill) => ({ name: skill.name, description: skill.description, content: skill.content }),
    ),
    commands: commandsForAgents(commands, personas, disabled),
    memory: toAgentMemoryPayload(sources.memory),
    memoryPolicy: await loadAgentMemoryPolicy(tenant.id),
    webSearch: agentWebSearchFromRows(sources.webSearch, webPacks),
    usageLimits: caller.user
      ? await buildUsageLimits(sources.tokenLimits, matchedRoleIds, tenant.id, caller.user.id, now)
      : [],
    modelPricing: buildModelPricing(models, modelsDevData),
    security: await buildLicensedAgentSecurity(licenseCtx, sources.security),
    sandbox: sandboxEntries.length > 0 ? { entries: sandboxEntries } : undefined,
    advisor: buildLicensedAgentAdvisor(
      licenseCtx,
      sources.advisor,
      rolePermission(matchedRoles, "advisorPolicy", AdvisorConfig.RoleOverride),
    ),
    agentsMd: toAgentsMdPayload(caller.agentsMd) ?? undefined,
    sessionExports: await loadAgentSessionExportsBlock(tenant.id, licenseCtx),
    sessionTimeouts: SessionTimeoutPolicy.agentTimeouts(tenant),
    configTtlHours: tenant.configTtlHours,
    networkProxy: await loadAgentNetworkProxy(tenant.id),
    logging: await loadAgentLogging(tenant.id),
    documents: agentDocuments({
      pagePreviewsToModel: sources.pagePreviewsToModel,
      documentRenderingLicensed: hasLicenseFeature(licenseCtx, "documentRendering"),
      policies: sources.policies,
    }),
    auditFingerprint: hasLicenseFeature(licenseCtx, "auditTrail")
      ? await loadAgentAuditFingerprint(tenant.id)
      : undefined,
    auditRecording: caller.auditRecording.managed,
    elevatedExecution: caller.elevatedExecution.managed,
    trustedCaCertificates: await loadAgentTrustedCertificates(tenant.id),
    controls: resolveCallerControls(
      sources.policies,
      { roleIds: matchedRoleIds, userId: caller.user?.id ?? null },
      policyBlock,
    ),
    policyBlock,
    extensions: enterprise.sections,
  }
}

function validated(body: Body): Body {
  const result = ManagedConfigV2.parse(JSON.parse(JSON.stringify(body)))
  if (result.success) return result.data
  logger.error("agent config failed the managed config v2 contract", {
    issues: result.issues.map((issue) => ({ path: issue.path, code: issue.code })),
  })
  throw new ApiError(500, "The agent configuration could not be built.")
}

export async function buildManagedConfig(caller: AgentConfigCaller): Promise<BuiltAgentConfig> {
  const now = new Date()
  const [sources, extras] = await Promise.all([
    loadAgentConfigSources(caller.tenant.id, now, caller.seedDefaults),
    managedExtras(caller.tenant.id, caller.licenseCtx),
  ])
  const [body, etag] = await Promise.all([
    assemble(caller, sources, extras, now),
    etagOf(caller.tenant.id, extras, caller.agentsMd, caller.auditRecording, caller.elevatedExecution.etagPart),
  ])
  return { body: validated(body), etag }
}
