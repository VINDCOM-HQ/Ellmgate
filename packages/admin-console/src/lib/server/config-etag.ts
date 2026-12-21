import { eq } from "drizzle-orm"
import { db, withTenantDbTransaction } from "#db"
import {
  tenantTable,
  roleTable,
  roleSubjectAssignmentTable,
  policyTable,
  llmConfigTable,
  toolPermissionTable,
  agentPersonaTable,
  mcpServerTable,
  gatewayMcpToolAllowlistTable,
  managedConfigListTable,
  managedCommandTable,
  managedSkillTable,
  memoryConfigTable,
  memoryPolicyTable,
  webSearchPolicyTable,
  tokenLimitTable,
  securityConfigTable,
  advisorConfigTable,
  declarativePluginTable,
  agentsMdTemplateTable,
  agentsMdUserAssignmentTable,
  agentsMdRoleAssignmentTable,
  sandboxPolicyTable,
  agentRegistrationTable,
  sessionExportPolicyTable,
  networkProxySettingsTable,
  loggingSettingsTable,
  documentSettingsTable,
  policyBlockSettingsTable,
  personaAvailabilityTable,
} from "#schema"
import { computeETag, missingTableFallback, safeTableFallback } from "#lib/server/api-utils.ts"
import { env } from "#runtime-env"
import { collectTenantEnterpriseAgentConfigEtagParts } from "#lib/server/enterprise-agent-config-sections.ts"
import { resolveManagedWebSearchPacks, type ManagedWebSearchPacks } from "#lib/server/web-search-managed.ts"
import { WebSearchPolicy } from "@vindcom/platform-core/schemas/web-search-policy"
import { findModelLimit, getModelsDevData } from "#lib/server/models-dev.ts"
import { modelLimitsDigestInput } from "#lib/server/model-limits.ts"
import { ManagedConfigV2 } from "@vindcom/platform-core/config/managed-config-v2"

type TimestampRow = { updatedAt: Date | null }

export type PrincipalPolicyTuple = {
  resourceType: string
  resourceId: string
  effect: string
}

export const CONFIG_PRINCIPAL_DIGEST_VERSION = "config-principal-digest-v1"

const TUPLE_FIELD_SEPARATOR = "\u0000"

function joinDigestFields(fields: (string | number)[]): string {
  return fields.map((field) => String(field)).join(TUPLE_FIELD_SEPARATOR)
}

export function buildPrincipalDigestInput(tuples: PrincipalPolicyTuple[], policyVersion: string): string[] {
  const encoded = tuples.map((t) => joinDigestFields([t.resourceType, t.resourceId, t.effect]))
  return [...encoded].sort().concat(`policyVersion:${policyVersion}`)
}

export async function computePrincipalDigest(tuples: PrincipalPolicyTuple[], policyVersion: string): Promise<string> {
  return computeETag(buildPrincipalDigestInput(tuples, policyVersion))
}

export function buildConfigETagInput(
  timestamps: number[],
  gatewayUrl: string,
  policyRevision: number,
  principalDigest: string,
  enterpriseEtagParts: readonly string[] = [],
  webPacks: ManagedWebSearchPacks = WebSearchPolicy.NO_PACKS,
  subjectDigest = "",
  modelLimitsDigest = "",
  sandboxDigest = "",
  auditRecordingPart = "",
): (number | string)[] {
  const base = [
    `formatVersion:${ManagedConfigV2.FORMAT_VERSION}`,
    ...timestamps,
    `gateway:${gatewayUrl}`,
    `policyRevision:${policyRevision}`,
    `principalDigest:${principalDigest}`,
    ...enterpriseEtagParts.map((part) => `enterprise:${part}`),
    `categoryPack:${webPacks.categoryPack?.sha256 ?? ""}`,
    `threatFeedPack:${webPacks.threatFeedPack?.sha256 ?? ""}`,
  ]
  const withSubject = subjectDigest === "" ? base : [...base, `subject:${subjectDigest}`]
  const withLimits = modelLimitsDigest === "" ? withSubject : [...withSubject, `modelLimits:${modelLimitsDigest}`]
  const withSandbox = sandboxDigest === "" ? withLimits : [...withLimits, `sandbox:${sandboxDigest}`]
  return auditRecordingPart === "" ? withSandbox : [...withSandbox, `auditRecording:${auditRecordingPart}`]
}

export type SandboxPolicyDigestRow = {
  readonly id: string
  readonly scope: string
  readonly scopeId: string
  readonly mode: string
  readonly allowNetwork: boolean
  readonly allowHosts: unknown
  readonly allowPaths: unknown
}

export type SandboxHostRegistration = { readonly userId: string; readonly hostname: string }

const normalisedHostname = (value: string): string => value.trim().toLowerCase()

function policyNamedHostnames(rows: readonly SandboxPolicyDigestRow[]): ReadonlySet<string> {
  return new Set(rows.filter((row) => row.scope === "hostname").map((row) => normalisedHostname(row.scopeId)))
}

export function buildSandboxPolicyDigestInput(
  rows: readonly SandboxPolicyDigestRow[],
  registrations: readonly SandboxHostRegistration[],
): string[] {
  const named = policyNamedHostnames(rows)
  const policies = rows.map((row) =>
    joinDigestFields([
      "policy",
      row.id,
      row.scope,
      row.scopeId,
      row.mode,
      row.allowNetwork ? "network" : "no-network",
      JSON.stringify(row.allowHosts ?? []),
      JSON.stringify(row.allowPaths ?? []),
    ]),
  )
  const hosts = registrations
    .filter((registration) => named.has(normalisedHostname(registration.hostname)))
    .map((registration) => joinDigestFields(["host", registration.userId, normalisedHostname(registration.hostname)]))
  return [...new Set([...policies, ...hosts])].sort()
}

async function readSandboxHostRegistrations(tenantId: string): Promise<SandboxHostRegistration[]> {
  return db()
    .select({ userId: agentRegistrationTable.userId, hostname: agentRegistrationTable.hostname })
    .from(agentRegistrationTable)
    .where(eq(agentRegistrationTable.tenantId, tenantId))
    .catch(missingTableFallback([] as SandboxHostRegistration[]))
}

export async function computeSandboxPolicyDigest(tenantId: string): Promise<string> {
  const rows = await db()
    .select({
      id: sandboxPolicyTable.id,
      scope: sandboxPolicyTable.scope,
      scopeId: sandboxPolicyTable.scopeId,
      mode: sandboxPolicyTable.mode,
      allowNetwork: sandboxPolicyTable.allowNetwork,
      allowHosts: sandboxPolicyTable.allowHosts,
      allowPaths: sandboxPolicyTable.allowPaths,
    })
    .from(sandboxPolicyTable)
    .where(eq(sandboxPolicyTable.tenantId, tenantId))
    .catch(missingTableFallback([] as SandboxPolicyDigestRow[]))
  if (rows.length === 0) return ""
  const registrations = policyNamedHostnames(rows).size > 0 ? await readSandboxHostRegistrations(tenantId) : []
  return computeETag(buildSandboxPolicyDigestInput(rows, registrations))
}

export async function computeModelLimitsDigest(tenantId: string): Promise<string> {
  const [models, catalogue] = await Promise.all([
    db()
      .select({ providerId: llmConfigTable.providerId, modelId: llmConfigTable.modelId })
      .from(llmConfigTable)
      .where(eq(llmConfigTable.tenantId, tenantId))
      .catch(safeTableFallback([] as { providerId: string; modelId: string }[])),
    getModelsDevData(),
  ])
  if (models.length === 0) return ""
  return computeETag(
    modelLimitsDigestInput(models.map((m) => ({ ...m, limit: findModelLimit(catalogue, m.providerId, m.modelId) }))),
  )
}

function grantEffect(row: { isAllowed: boolean; enabled: boolean; policyVersion: string }): string {
  return joinDigestFields([row.isAllowed ? "allow" : "deny", row.enabled ? "enabled" : "disabled", row.policyVersion])
}

export async function collectPrincipalPolicyTuples(tenantId: string): Promise<PrincipalPolicyTuple[]> {
  const [grants, memberships, roles, policies, toolPerms, mcpServers] = await Promise.all([
    db()
      .select({
        integrationAccessKeyId: gatewayMcpToolAllowlistTable.integrationAccessKeyId,
        capabilityKind: gatewayMcpToolAllowlistTable.capabilityKind,
        capabilityNameNormalised: gatewayMcpToolAllowlistTable.capabilityNameNormalised,
        isAllowed: gatewayMcpToolAllowlistTable.isAllowed,
        enabled: gatewayMcpToolAllowlistTable.enabled,
        policyVersion: gatewayMcpToolAllowlistTable.policyVersion,
      })
      .from(gatewayMcpToolAllowlistTable)
      .where(eq(gatewayMcpToolAllowlistTable.tenantId, tenantId))
      .catch(
        safeTableFallback(
          [] as {
            integrationAccessKeyId: string
            capabilityKind: string
            capabilityNameNormalised: string
            isAllowed: boolean
            enabled: boolean
            policyVersion: string
          }[],
        ),
      ),
    db()
      .select({
        roleId: roleSubjectAssignmentTable.roleId,
        subjectId: roleSubjectAssignmentTable.subjectId,
        status: roleSubjectAssignmentTable.status,
      })
      .from(roleSubjectAssignmentTable)
      .where(eq(roleSubjectAssignmentTable.tenantId, tenantId))
      .catch(safeTableFallback([] as { roleId: string; subjectId: string; status: string }[])),
    db()
      .select({ id: roleTable.id, name: roleTable.name, applicability: roleTable.applicability })
      .from(roleTable)
      .where(eq(roleTable.tenantId, tenantId))
      .catch(safeTableFallback([] as { id: string; name: string; applicability: string }[])),
    db()
      .select({
        id: policyTable.id,
        type: policyTable.type,
        priority: policyTable.priority,
        enabled: policyTable.enabled,
      })
      .from(policyTable)
      .where(eq(policyTable.tenantId, tenantId))
      .catch(safeTableFallback([] as { id: string; type: string; priority: number; enabled: boolean }[])),
    db()
      .select({
        roleId: toolPermissionTable.roleId,
        toolId: toolPermissionTable.toolId,
        pattern: toolPermissionTable.pattern,
        action: toolPermissionTable.action,
        priority: toolPermissionTable.priority,
      })
      .from(toolPermissionTable)
      .where(eq(toolPermissionTable.tenantId, tenantId))
      .catch(
        safeTableFallback(
          [] as { roleId: string; toolId: string; pattern: string | null; action: string; priority: number }[],
        ),
      ),
    db()
      .select({ id: mcpServerTable.id, name: mcpServerTable.name, enabled: mcpServerTable.enabled })
      .from(mcpServerTable)
      .where(eq(mcpServerTable.tenantId, tenantId))
      .catch(safeTableFallback([] as { id: string; name: string; enabled: boolean }[])),
  ])

  return [
    ...grants.map((g) => ({
      resourceType: "mcp_tool_grant",
      resourceId: joinDigestFields([g.integrationAccessKeyId, g.capabilityKind, g.capabilityNameNormalised]),
      effect: grantEffect(g),
    })),
    ...memberships.map((m) => ({
      resourceType: "role_subject_assignment",
      resourceId: joinDigestFields([m.roleId, m.subjectId]),
      effect: m.status,
    })),
    ...roles.map((r) => ({
      resourceType: "role",
      resourceId: r.id,
      effect: joinDigestFields([r.applicability, r.name]),
    })),
    ...policies.map((p) => ({
      resourceType: "policy",
      resourceId: p.id,
      effect: joinDigestFields([p.enabled ? "enabled" : "disabled", p.type, p.priority]),
    })),
    ...toolPerms.map((t) => ({
      resourceType: "tool_permission",
      resourceId: joinDigestFields([t.roleId, t.toolId, t.pattern ?? ""]),
      effect: joinDigestFields([t.action, t.priority]),
    })),
    ...mcpServers.map((s) => ({
      resourceType: "mcp_server",
      resourceId: s.id,
      effect: joinDigestFields([s.enabled ? "enabled" : "disabled", s.name]),
    })),
  ]
}

export async function computeConfigPrincipalDigest(tenantId: string): Promise<string> {
  const tuples = await collectPrincipalPolicyTuples(tenantId)
  return computePrincipalDigest(tuples, CONFIG_PRINCIPAL_DIGEST_VERSION)
}

async function readTenantPolicyRevision(tenantId: string): Promise<number> {
  const rows = await db()
    .select({ policyRevision: tenantTable.policyRevision })
    .from(tenantTable)
    .where(eq(tenantTable.id, tenantId))
    .limit(1)
    .catch(safeTableFallback([] as { policyRevision: number }[]))
  return Number(rows[0]?.policyRevision ?? 0)
}

async function collectConfigTimestamps(tenantId: string): Promise<number[]> {
  const [
    tenants,
    roles,
    policies,
    models,
    toolPerms,
    personas,
    mcpServers,
    configLists,
    commands,
    managedSkills,
    memoryRows,
    webSearchRows,
    tokenLimits,
    securityRows,
    advisorRows,
    declarativePluginRows,
    agentsMdRows,
    memoryPolicyRows,
    sessionExportPolicyRows,
    networkProxyRows,
    loggingRows,
    documentSettingsRows,
    policyBlockRows,
    personaAvailabilityRows,
  ] = await Promise.all([
    db().select({ updatedAt: tenantTable.updatedAt }).from(tenantTable).where(eq(tenantTable.id, tenantId)).limit(1),
    db().select({ updatedAt: roleTable.updatedAt }).from(roleTable).where(eq(roleTable.tenantId, tenantId)),
    db().select({ updatedAt: policyTable.updatedAt }).from(policyTable).where(eq(policyTable.tenantId, tenantId)),
    db()
      .select({ updatedAt: llmConfigTable.updatedAt })
      .from(llmConfigTable)
      .where(eq(llmConfigTable.tenantId, tenantId)),
    db()
      .select({ updatedAt: toolPermissionTable.updatedAt })
      .from(toolPermissionTable)
      .where(eq(toolPermissionTable.tenantId, tenantId)),
    db()
      .select({ updatedAt: agentPersonaTable.updatedAt })
      .from(agentPersonaTable)
      .where(eq(agentPersonaTable.tenantId, tenantId)),
    db()
      .select({ updatedAt: mcpServerTable.updatedAt })
      .from(mcpServerTable)
      .where(eq(mcpServerTable.tenantId, tenantId)),
    db()
      .select({ updatedAt: managedConfigListTable.updatedAt })
      .from(managedConfigListTable)
      .where(eq(managedConfigListTable.tenantId, tenantId)),
    db()
      .select({ updatedAt: managedCommandTable.updatedAt })
      .from(managedCommandTable)
      .where(eq(managedCommandTable.tenantId, tenantId)),
    db()
      .select({ updatedAt: managedSkillTable.updatedAt })
      .from(managedSkillTable)
      .where(eq(managedSkillTable.tenantId, tenantId)),
    db()
      .select({ updatedAt: memoryConfigTable.updatedAt })
      .from(memoryConfigTable)
      .where(eq(memoryConfigTable.tenantId, tenantId)),
    db()
      .select({ updatedAt: webSearchPolicyTable.updatedAt })
      .from(webSearchPolicyTable)
      .where(eq(webSearchPolicyTable.tenantId, tenantId)),
    db()
      .select({ updatedAt: tokenLimitTable.updatedAt })
      .from(tokenLimitTable)
      .where(eq(tokenLimitTable.tenantId, tenantId)),
    db()
      .select({ updatedAt: securityConfigTable.updatedAt })
      .from(securityConfigTable)
      .where(eq(securityConfigTable.tenantId, tenantId))
      .catch(safeTableFallback([] as TimestampRow[])),
    db()
      .select({ updatedAt: advisorConfigTable.updatedAt })
      .from(advisorConfigTable)
      .where(eq(advisorConfigTable.tenantId, tenantId))
      .catch(safeTableFallback([] as TimestampRow[])),
    withTenantDbTransaction(tenantId, (tx) =>
      tx
        .select({ updatedAt: declarativePluginTable.updatedAt })
        .from(declarativePluginTable)
        .where(eq(declarativePluginTable.tenantId, tenantId)),
    ).catch(safeTableFallback([] as TimestampRow[])),
    withTenantDbTransaction(tenantId, async (tx) => {
      const templates = await tx
        .select({ updatedAt: agentsMdTemplateTable.updatedAt })
        .from(agentsMdTemplateTable)
        .where(eq(agentsMdTemplateTable.tenantId, tenantId))
      const userAssignments = await tx
        .select({ updatedAt: agentsMdUserAssignmentTable.updatedAt })
        .from(agentsMdUserAssignmentTable)
        .where(eq(agentsMdUserAssignmentTable.tenantId, tenantId))
      const roleAssignments = await tx
        .select({ updatedAt: agentsMdRoleAssignmentTable.updatedAt })
        .from(agentsMdRoleAssignmentTable)
        .where(eq(agentsMdRoleAssignmentTable.tenantId, tenantId))
      return [...templates, ...userAssignments, ...roleAssignments]
    }).catch(safeTableFallback([] as TimestampRow[])),
    withTenantDbTransaction(tenantId, (tx) =>
      tx
        .select({ updatedAt: memoryPolicyTable.updatedAt })
        .from(memoryPolicyTable)
        .where(eq(memoryPolicyTable.tenantId, tenantId)),
    ).catch(safeTableFallback([] as TimestampRow[])),
    db()
      .select({ updatedAt: sessionExportPolicyTable.updatedAt })
      .from(sessionExportPolicyTable)
      .where(eq(sessionExportPolicyTable.tenantId, tenantId))
      .catch(missingTableFallback([] as TimestampRow[])),
    db()
      .select({ updatedAt: networkProxySettingsTable.updatedAt })
      .from(networkProxySettingsTable)
      .where(eq(networkProxySettingsTable.tenantId, tenantId))
      .catch(missingTableFallback([] as TimestampRow[])),
    db()
      .select({ updatedAt: loggingSettingsTable.updatedAt })
      .from(loggingSettingsTable)
      .where(eq(loggingSettingsTable.tenantId, tenantId))
      .catch(missingTableFallback([] as TimestampRow[])),
    db()
      .select({ updatedAt: documentSettingsTable.updatedAt })
      .from(documentSettingsTable)
      .where(eq(documentSettingsTable.tenantId, tenantId))
      .catch(missingTableFallback([] as TimestampRow[])),
    withTenantDbTransaction(tenantId, (tx) =>
      tx
        .select({ updatedAt: policyBlockSettingsTable.updatedAt })
        .from(policyBlockSettingsTable)
        .where(eq(policyBlockSettingsTable.tenantId, tenantId)),
    ).catch(missingTableFallback([] as TimestampRow[])),
    withTenantDbTransaction(tenantId, (tx) =>
      tx
        .select({ updatedAt: personaAvailabilityTable.updatedAt })
        .from(personaAvailabilityTable)
        .where(eq(personaAvailabilityTable.tenantId, tenantId)),
    ).catch(missingTableFallback([] as TimestampRow[])),
  ])

  return [
    ...tenants,
    ...roles,
    ...policies,
    ...models,
    ...toolPerms,
    ...personas,
    ...mcpServers,
    ...configLists,
    ...commands,
    ...managedSkills,
    ...memoryRows,
    ...webSearchRows,
    ...tokenLimits,
    ...securityRows,
    ...advisorRows,
    ...declarativePluginRows,
    ...agentsMdRows,
    ...memoryPolicyRows,
    ...sessionExportPolicyRows,
    ...networkProxyRows,
    ...loggingRows,
    ...documentSettingsRows,
    ...policyBlockRows,
    ...personaAvailabilityRows,
  ].map((r) => r.updatedAt?.getTime() ?? 0)
}

export async function computeConfigETag(
  tenantId: string,
  resolvedWebPacks?: ManagedWebSearchPacks,
  subjectDigest = "",
  resolvedEnterpriseEtagParts?: readonly string[],
  auditRecordingPart = "",
): Promise<string> {
  const [timestamps, policyRevision, principalDigest, enterpriseEtagParts, webPacks, modelLimitsDigest, sandboxDigest] =
    await Promise.all([
      collectConfigTimestamps(tenantId),
      readTenantPolicyRevision(tenantId),
      computeConfigPrincipalDigest(tenantId),
      resolvedEnterpriseEtagParts ?? collectTenantEnterpriseAgentConfigEtagParts(tenantId),
      resolvedWebPacks ?? resolveManagedWebSearchPacks(tenantId),
      computeModelLimitsDigest(tenantId),
      computeSandboxPolicyDigest(tenantId),
    ])

  return computeETag(
    buildConfigETagInput(
      timestamps,
      env().GATEWAY_URL,
      policyRevision,
      principalDigest,
      enterpriseEtagParts,
      webPacks,
      subjectDigest,
      modelLimitsDigest,
      sandboxDigest,
      auditRecordingPart,
    ),
  )
}
