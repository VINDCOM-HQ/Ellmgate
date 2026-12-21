import { and, eq, sql, type SQL } from "drizzle-orm"
import {
  advisorConfigTable,
  agentPersonaTable,
  managedCommandTable,
  managedConfigListTable,
  managedSkillTable,
  policyTable,
  securityConfigTable,
  webSearchPolicyTable,
} from "#schema"
import { AdvisorConfig } from "@vindcom/platform-core/schemas/advisor-config"
import { z } from "zod"
import { AgentPersona } from "@vindcom/platform-core/schemas/agent-persona"
import { RoutingRule } from "@vindcom/platform-core/schemas/routing-rule"
import { SecurityConfig } from "@vindcom/platform-core/schemas/security-config"
import { ManagedSkill } from "@vindcom/platform-core/schemas/managed-skill"
import {
  caseInsensitiveName,
  exactName,
  type CollectionAdapter,
  type PackTransaction,
  type SingletonAdapter,
} from "#lib/server/config-pack-apply.ts"
import { savableContentFilterProblem } from "#lib/server/content-filter-rules.ts"
import { PolicyType } from "#lib/policy-type.ts"
import { isAttachmentType } from "#lib/attachment-policy.ts"
import { attachmentRulesProblem, savableAttachmentRules } from "#lib/server/attachment-policy-rules.ts"
import { freshRuleIds } from "#lib/server/policy-rule-ids.ts"
import { EngineBuiltInAgents } from "#lib/server/engine-built-in-agents.ts"
import { EditionLimitGuard } from "#lib/server/edition-limit-guard.ts"

function str(v: unknown, fallback = ""): string {
  return typeof v === "string" ? v : fallback
}

function bool(v: unknown, fallback = false): boolean {
  return typeof v === "boolean" ? v : fallback
}

function int(v: unknown, fallback = 0): number {
  return typeof v === "number" && Number.isInteger(v) ? v : fallback
}

function arr(v: unknown): unknown[] {
  return Array.isArray(v) ? v : []
}

function obj(v: unknown): Record<string, unknown> {
  return v !== null && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.entries(v)) : {}
}

function nullable<T>(v: unknown, check: (v: unknown) => v is T): T | null {
  return check(v) ? v : null
}

const isString = (v: unknown): v is string => typeof v === "string"

function jsonb(value: unknown): SQL {
  return sql`${JSON.stringify(value)}::jsonb`
}

function issuePaths(issues: readonly { path: readonly PropertyKey[] }[]): string {
  return [...new Set(issues.map((issue) => issue.path.map(String).join(".") || "value"))].join(", ")
}

function personaSpecialty(v: unknown): string | undefined {
  if (v === null || v === undefined) return undefined
  const parsed = AgentPersona.Specialty.safeParse(v)
  if (!parsed.success) throw new Error("Invalid persona specialty: use text of at most 128 characters")
  return parsed.data
}

function personaModelStrategy(v: unknown): AgentPersona.ModelStrategy {
  const parsed = AgentPersona.ModelStrategy.safeParse(v ?? undefined)
  if (!parsed.success) throw new Error("Invalid persona model strategy: use inherit, user_choice, fixed or routed")
  return parsed.data
}

function personaModel(v: unknown): RoutingRule.ModelRef | null {
  if (v === null || v === undefined) return null
  const parsed = RoutingRule.ModelRef.safeParse(v)
  if (!parsed.success) throw new Error("Invalid persona model: use an object with providerId and modelId")
  return parsed.data
}

function personaRoutingRules(v: unknown): RoutingRule.Info[] {
  const parsed = z.array(RoutingRule.Info).safeParse(v ?? [])
  if (!parsed.success) throw new Error(`Invalid persona routing rules: ${issuePaths(parsed.error.issues)}`)
  return parsed.data
}

function portableSecuritySettings(data: Record<string, unknown>): SecurityConfig.PackPortable {
  const parsed = SecurityConfig.PackPortable.safeParse(data)
  if (!parsed.success) throw new Error(`Invalid security settings: ${issuePaths(parsed.error.issues)}`)
  return parsed.data
}

const PackNestedSecurity = z.object({
  secretScanning: SecurityConfig.Info.shape.secretScanning.prefault({}),
  injectionDetection: SecurityConfig.Info.shape.injectionDetection.prefault({}),
  canaryTokens: SecurityConfig.Info.shape.canaryTokens.prefault({}),
  termMasking: SecurityConfig.Info.shape.termMasking.prefault({}),
  pciProtection: SecurityConfig.Info.shape.pciProtection.prefault({}),
  piiProtection: SecurityConfig.Info.shape.piiProtection.prefault({}),
})

export type PackNestedSecurity = z.infer<typeof PackNestedSecurity>

function nestedOrAbsent(v: unknown): unknown {
  return v === null ? undefined : v
}

export function packSecuritySettings(data: Record<string, unknown>): PackNestedSecurity {
  const parsed = PackNestedSecurity.safeParse({
    secretScanning: nestedOrAbsent(data.secretScanning),
    injectionDetection: nestedOrAbsent(data.injectionDetection),
    canaryTokens: nestedOrAbsent(data.canaryTokens),
    termMasking: nestedOrAbsent(data.termMasking),
    pciProtection: nestedOrAbsent(data.pciProtection),
    piiProtection: nestedOrAbsent(data.piiProtection),
  })
  if (!parsed.success) throw new Error(`Invalid security settings: ${issuePaths(parsed.error.issues)}`)
  return parsed.data
}

async function inserted(rows: Promise<{ id: string }[]>): Promise<boolean> {
  return (await rows).length > 0
}

function buildPersonaValues(item: Record<string, unknown>) {
  const name = str(item.name)
  if (EngineBuiltInAgents.isReservedName(name)) throw new Error("this name belongs to a built-in agent")
  return {
    name,
    description: item.description != null ? str(item.description) : undefined,
    specialty: personaSpecialty(item.specialty),
    mode: str(item.mode, "subagent"),
    prompt: str(item.prompt),
    color: item.color != null ? str(item.color) : undefined,
    hidden: bool(item.hidden),
    modelStrategy: personaModelStrategy(item.modelStrategy),
    model: personaModel(item.model),
    routingRules: jsonb(personaRoutingRules(item.routingRules)),
    permission: jsonb(obj(item.permission)),
    enabled: bool(item.enabled, true),
  }
}

function buildPolicyValues(item: Record<string, unknown>) {
  const parsedType = PolicyType.safeParse(item.type)
  if (!parsedType.success) throw new Error("Unknown policy type")
  const type = parsedType.data
  const rules = arr(item.rules)
  const contentFilterProblem = savableContentFilterProblem(type, rules)
  if (contentFilterProblem) throw new Error(contentFilterProblem)
  const attachmentProblem = isAttachmentType(type) ? attachmentRulesProblem(rules) : null
  if (attachmentProblem) throw new Error(attachmentProblem)
  return {
    name: str(item.name),
    type,
    rules: jsonb(isAttachmentType(type) ? savableAttachmentRules(rules) : freshRuleIds(type, rules)),
    roleIds: jsonb([]),
    userIds: jsonb([]),
    priority: int(item.priority, 0),
    enabled: bool(item.enabled, true),
  }
}

function buildSkillValues(item: Record<string, unknown>) {
  const name = ManagedSkill.Name.safeParse(item.name)
  if (!name.success) {
    throw new Error(
      "Invalid skill name: use 1 to 128 letters, numbers, hyphens or underscores, not a reserved device name",
    )
  }
  return {
    name: name.data,
    description: str(item.description),
    content: str(item.content),
    disabled: bool(item.disabled),
  }
}

function buildCommandValues(item: Record<string, unknown>) {
  return {
    name: str(item.name),
    template: str(item.template),
    description: item.description != null ? str(item.description) : undefined,
    agent: nullable(item.agent, isString),
    model: nullable(item.model, isString),
    subtask: typeof item.subtask === "boolean" ? item.subtask : undefined,
  }
}

function buildConfigListValues(item: Record<string, unknown>) {
  return {
    configKey: str(item.configKey),
    entries: jsonb(arr(item.entries)),
  }
}

function buildSecurityConfigValues(data: Record<string, unknown>) {
  const portable = portableSecuritySettings(data)
  const nested = packSecuritySettings(data)
  return {
    enabled: bool(data.enabled, true),
    secretScanning: jsonb(nested.secretScanning),
    injectionDetection: jsonb(nested.injectionDetection),
    canaryTokens: jsonb(nested.canaryTokens),
    customPatterns: jsonb(arr(data.customPatterns)),
    termMasking: jsonb(nested.termMasking),
    pciProtection: jsonb(nested.pciProtection),
    piiProtection: jsonb(nested.piiProtection),
    shadowAiDiscovery: jsonb(obj(data.shadowAiDiscovery)),
    allowOpenTelemetryExport: bool(data.allowOpenTelemetryExport, false),
    allowObservabilityContentAccess: bool(data.allowObservabilityContentAccess, false),
    redactToolOutputSecrets: bool(data.redactToolOutputSecrets, true),
    allowlist: jsonb(portable.allowlist),
    storeTraceSpans: portable.storeTraceSpans,
    allowOperationalLogExport: portable.allowOperationalLogExport,
    siemExportEnabled: portable.siemExportEnabled,
    siemExportIntervalMinutes: portable.siemExportIntervalMinutes,
  }
}

const RETIRED_SECURITY_PACK_KEYS = ["vulnerabilityScanning"] as const

export function securityConfigPackExport(row: Record<string, unknown>): Record<string, unknown> {
  const excluded: ReadonlySet<string> = new Set([...SecurityConfig.PACK_EXCLUDED_KEYS, ...RETIRED_SECURITY_PACK_KEYS])
  return Object.fromEntries(Object.entries(row).filter(([key]) => !excluded.has(key)))
}

function buildWebSearchValues(data: Record<string, unknown>) {
  return {
    mode: str(data.mode, "blocklist"),
    blockedDomains: jsonb(arr(data.blockedDomains)),
    blockedCategories: jsonb(arr(data.blockedCategories)),
    allowedDomains: jsonb(arr(data.allowedDomains)),
    enabled: bool(data.enabled, true),
    enforcement: str(data.enforcement, "enforce") === "observe" ? "observe" : "enforce",
    recordSearchTerms: bool(data.recordSearchTerms, false),
    allowLocalServices: bool(data.allowLocalServices, true),
  }
}

function buildAdvisorConfigValues(data: Record<string, unknown>) {
  return {
    enabled: bool(data.enabled, true),
    sensitivity: str(data.sensitivity, "balanced"),
    checkCategories: jsonb(arr(data.checkCategories)),
    safeCommandCategories: jsonb(arr(data.safeCommandCategories)),
    model: typeof data.model === "string" ? data.model : null,
    maxTokens: typeof data.maxTokens === "number" ? data.maxTokens : 200,
    highRiskTools: AdvisorConfig.parseStoredHighRiskTools(data.highRiskTools),
  }
}

export const personaPackAdapter: CollectionAdapter<ReturnType<typeof buildPersonaValues>> = {
  nameField: "name",
  nameKey: exactName,
  build: buildPersonaValues,
  deleteAll: async (tx: PackTransaction, tenantId: string) => {
    await tx.delete(agentPersonaTable).where(eq(agentPersonaTable.tenantId, tenantId))
  },
  existingNames: async (tx, tenantId) =>
    (
      await tx
        .select({ name: agentPersonaTable.name })
        .from(agentPersonaTable)
        .where(eq(agentPersonaTable.tenantId, tenantId))
    ).map((row) => row.name),
  insert: (tx, tenantId, values) =>
    inserted(
      tx
        .insert(agentPersonaTable)
        .values({ ...values, tenantId })
        .returning({ id: agentPersonaTable.id }),
    ),
  limitRefusal: (tx, tenantId, names, replacing) =>
    EditionLimitGuard.importRefusal(tx, tenantId, "customPersonas", names, replacing),
}

export const policyPackAdapter: CollectionAdapter<ReturnType<typeof buildPolicyValues>> = {
  nameField: "name",
  nameKey: exactName,
  build: buildPolicyValues,
  deleteAll: async (tx, tenantId) => {
    await tx.delete(policyTable).where(eq(policyTable.tenantId, tenantId))
  },
  existingNames: async (tx, tenantId) =>
    (await tx.select({ name: policyTable.name }).from(policyTable).where(eq(policyTable.tenantId, tenantId))).map(
      (row) => row.name,
    ),
  insert: (tx, tenantId, values) =>
    inserted(
      tx
        .insert(policyTable)
        .values({ ...values, tenantId })
        .returning({ id: policyTable.id }),
    ),
  limitRefusal: (tx, tenantId, names, replacing) =>
    EditionLimitGuard.importRefusal(tx, tenantId, "policies", names, replacing),
}

export const skillPackAdapter: CollectionAdapter<ReturnType<typeof buildSkillValues>> = {
  nameField: "name",
  nameKey: caseInsensitiveName,
  build: buildSkillValues,
  deleteAll: async (tx, tenantId) => {
    await tx.delete(managedSkillTable).where(eq(managedSkillTable.tenantId, tenantId))
  },
  existingNames: async (tx, tenantId) =>
    (
      await tx
        .select({ name: managedSkillTable.name })
        .from(managedSkillTable)
        .where(eq(managedSkillTable.tenantId, tenantId))
    ).map((row) => row.name),
  insert: (tx, tenantId, values) =>
    inserted(
      tx
        .insert(managedSkillTable)
        .values({ ...values, tenantId })
        .returning({ id: managedSkillTable.id }),
    ),
}

export const commandPackAdapter: CollectionAdapter<ReturnType<typeof buildCommandValues>> = {
  nameField: "name",
  nameKey: exactName,
  build: buildCommandValues,
  deleteAll: async (tx, tenantId) => {
    await tx.delete(managedCommandTable).where(eq(managedCommandTable.tenantId, tenantId))
  },
  existingNames: async (tx, tenantId) =>
    (
      await tx
        .select({ name: managedCommandTable.name })
        .from(managedCommandTable)
        .where(eq(managedCommandTable.tenantId, tenantId))
    ).map((row) => row.name),
  insert: (tx, tenantId, values) =>
    inserted(
      tx
        .insert(managedCommandTable)
        .values({ ...values, tenantId })
        .returning({ id: managedCommandTable.id }),
    ),
}

export const configListPackAdapter: CollectionAdapter<ReturnType<typeof buildConfigListValues>> = {
  nameField: "configKey",
  nameKey: exactName,
  build: buildConfigListValues,
  deleteAll: async (tx, tenantId) => {
    await tx.delete(managedConfigListTable).where(eq(managedConfigListTable.tenantId, tenantId))
  },
  existingNames: async (tx, tenantId) =>
    (
      await tx
        .select({ configKey: managedConfigListTable.configKey })
        .from(managedConfigListTable)
        .where(eq(managedConfigListTable.tenantId, tenantId))
    ).map((row) => row.configKey),
  insert: (tx, tenantId, values) =>
    inserted(
      tx
        .insert(managedConfigListTable)
        .values({ ...values, tenantId })
        .returning({ id: managedConfigListTable.id }),
    ),
}

export const securityConfigPackAdapter: SingletonAdapter<ReturnType<typeof buildSecurityConfigValues>> = {
  build: buildSecurityConfigValues,
  findId: async (tx, tenantId) =>
    (
      await tx
        .select({ id: securityConfigTable.id })
        .from(securityConfigTable)
        .where(eq(securityConfigTable.tenantId, tenantId))
        .limit(1)
    )[0]?.id,
  update: (tx, tenantId, id, values) =>
    inserted(
      tx
        .update(securityConfigTable)
        .set(values)
        .where(and(eq(securityConfigTable.id, id), eq(securityConfigTable.tenantId, tenantId)))
        .returning({ id: securityConfigTable.id }),
    ),
  insert: (tx, tenantId, values) =>
    inserted(
      tx
        .insert(securityConfigTable)
        .values({ ...values, tenantId })
        .returning({ id: securityConfigTable.id }),
    ),
}

export const webSearchPackAdapter: SingletonAdapter<ReturnType<typeof buildWebSearchValues>> = {
  build: buildWebSearchValues,
  findId: async (tx, tenantId) =>
    (
      await tx
        .select({ id: webSearchPolicyTable.id })
        .from(webSearchPolicyTable)
        .where(eq(webSearchPolicyTable.tenantId, tenantId))
        .limit(1)
    )[0]?.id,
  update: (tx, tenantId, id, values) =>
    inserted(
      tx
        .update(webSearchPolicyTable)
        .set(values)
        .where(and(eq(webSearchPolicyTable.id, id), eq(webSearchPolicyTable.tenantId, tenantId)))
        .returning({ id: webSearchPolicyTable.id }),
    ),
  insert: (tx, tenantId, values) =>
    inserted(
      tx
        .insert(webSearchPolicyTable)
        .values({ ...values, tenantId })
        .returning({ id: webSearchPolicyTable.id }),
    ),
}

export const advisorConfigPackAdapter: SingletonAdapter<ReturnType<typeof buildAdvisorConfigValues>> = {
  build: buildAdvisorConfigValues,
  findId: async (tx, tenantId) =>
    (
      await tx
        .select({ id: advisorConfigTable.id })
        .from(advisorConfigTable)
        .where(eq(advisorConfigTable.tenantId, tenantId))
        .limit(1)
    )[0]?.id,
  update: (tx, tenantId, id, values) =>
    inserted(
      tx
        .update(advisorConfigTable)
        .set(values)
        .where(and(eq(advisorConfigTable.id, id), eq(advisorConfigTable.tenantId, tenantId)))
        .returning({ id: advisorConfigTable.id }),
    ),
  insert: (tx, tenantId, values) =>
    inserted(
      tx
        .insert(advisorConfigTable)
        .values({ ...values, tenantId })
        .returning({ id: advisorConfigTable.id }),
    ),
}
