import { stringify, parse } from "yaml"
import { z } from "zod"
import { eq } from "drizzle-orm"
import { db } from "#db"
import {
  agentPersonaTable,
  policyTable,
  managedSkillTable,
  managedCommandTable,
  securityConfigTable,
  webSearchPolicyTable,
  managedConfigListTable,
  advisorConfigTable,
} from "#schema"
import { ApiError, safeTableFallback } from "#lib/server/api-utils.ts"
import {
  applyCollectionRows,
  applySingletonRow,
  existingSettingsKept,
  keepsExistingSettings,
  type ApplyResult,
  type ConflictStrategy,
} from "#lib/server/config-pack-apply.ts"
import {
  advisorConfigPackAdapter,
  commandPackAdapter,
  configListPackAdapter,
  personaPackAdapter,
  policyPackAdapter,
  securityConfigPackAdapter,
  securityConfigPackExport,
  skillPackAdapter,
  webSearchPackAdapter,
} from "#lib/server/config-pack-tables.ts"
import { LanguagePolicy } from "@vindcom/platform-core/schemas/language-policy"
import { createLanguagePolicyIfAbsent, loadLanguagePolicy, replaceLanguagePolicy } from "#lib/server/language-policy.ts"
import { applyPackAgentsMdTemplates, exportPackAgentsMdTemplates } from "#lib/server/config-pack-agents-md.ts"
import { applyPackMemoryConfig, exportPackMemoryConfig, packMemoryWarnings } from "#lib/server/config-pack-memory.ts"
import type { MemoryConfigAuditDetails } from "#lib/server/memory-config-audit.ts"
import { MemoryConfig } from "@vindcom/platform-core/schemas/memory-config"
import { applyPackMemoryPolicy, exportPackMemoryPolicy } from "#lib/server/config-pack-memory-policy.ts"
import { getEffectiveLicenseContext, hasLicenseFeature } from "#lib/server/license-features.ts"
import { loadOptionalSecurityPolicies } from "#lib/server/enterprise/loaders/security-policies.ts"
import { createSecurityPoliciesHost } from "#lib/server/enterprise/hosts/security-policies-host.ts"

export const SECTION_KEYS = [
  "personas",
  "policies",
  "skills",
  "commands",
  "securityConfig",
  "webSearch",
  "memoryConfig",
  "memoryPolicy",
  "advisorConfig",
  "configLists",
  "languagePolicy",
  "agentsMdTemplates",
] as const

export type SectionKey = (typeof SECTION_KEYS)[number]
export type { ApplyResult, ConflictStrategy } from "#lib/server/config-pack-apply.ts"
export { EXISTING_SETTINGS_KEPT } from "#lib/server/config-pack-apply.ts"

export interface PackMeta {
  name: string
  description: string
  exportedAt: string
  exportedBy: string
}

export interface PreviewSection {
  count: number
  valid: boolean
  errors: string[]
}

export interface PreviewResult {
  version: number
  meta: PackMeta
  sections: Partial<Record<SectionKey, PreviewSection>>
  unknownSections: string[]
  warnings: string[]
}

export interface PackApplyOutcome {
  results: Record<string, ApplyResult>
  memoryAudit: MemoryConfigAuditDetails | null
}

export interface ConfigPack {
  version: 1
  meta: PackMeta
  [key: string]: unknown
}

export interface SectionDescriptor {
  key: SectionKey
  label: string
  group: "collections" | "settings"
  description: string
}

export const SECTION_DESCRIPTORS: SectionDescriptor[] = [
  { key: "personas", label: "Personas", group: "collections", description: "Agent personas and model routing" },
  { key: "policies", label: "Policies", group: "collections", description: "Tool and model access policies" },
  { key: "skills", label: "Skills", group: "collections", description: "Managed skill documents" },
  { key: "commands", label: "Commands", group: "collections", description: "Slash command templates" },
  {
    key: "agentsMdTemplates",
    label: "AGENTS.md templates",
    group: "collections",
    description: "AGENTS.md templates (assignments are not exported)",
  },
  { key: "securityConfig", label: "Security", group: "settings", description: "Scanning and protection settings" },
  { key: "webSearch", label: "Web Search", group: "settings", description: "Domain allow/blocklists" },
  {
    key: "memoryConfig",
    label: "Context and sessions",
    group: "settings",
    description: "Compaction, context window and session retention settings",
  },
  {
    key: "memoryPolicy",
    label: "Workspace memory",
    group: "settings",
    description: "Agent workspace memory on or off, retention, limits and blocked categories",
  },
  { key: "advisorConfig", label: "Advisor", group: "settings", description: "Pre-execution safety gate settings" },
  { key: "configLists", label: "Instructions", group: "settings", description: "Instruction string arrays" },
  {
    key: "languagePolicy",
    label: "Language & Style",
    group: "settings",
    description: "Response language, spelling, tone and wording rules",
  },
]

export function isSectionKey(value: string): value is SectionKey {
  return (SECTION_KEYS as readonly string[]).includes(value)
}

export const CONFIG_PACK_INVALID_YAML_CODE = "config_pack_invalid_yaml"
export const CONFIG_PACK_VERSION_UNSUPPORTED_CODE = "config_pack_version_unsupported"
export const CONFIG_PACK_INVALID_FORMAT_CODE = "config_pack_invalid_format"
export const CONFIG_PACK_SUPPORTED_VERSION = 1

export class InvalidConfigPackYamlError extends ApiError {
  constructor() {
    super(400, "The config pack is not valid YAML", CONFIG_PACK_INVALID_YAML_CODE)
    this.name = "InvalidConfigPackYamlError"
  }
}

export class UnsupportedConfigPackVersionError extends ApiError {
  constructor() {
    super(422, "This config pack version is not supported", CONFIG_PACK_VERSION_UNSUPPORTED_CODE, {
      details: { supportedVersion: CONFIG_PACK_SUPPORTED_VERSION },
    })
    this.name = "UnsupportedConfigPackVersionError"
  }
}

export class InvalidConfigPackFormatError extends ApiError {
  constructor() {
    super(422, "The config pack is missing its version or meta fields", CONFIG_PACK_INVALID_FORMAT_CODE)
    this.name = "InvalidConfigPackFormatError"
  }
}

const META_KEYS = new Set(["id", "tenantId", "createdAt", "updatedAt"])

function stripMeta(row: Record<string, unknown>): Record<string, unknown> {
  const result: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(row)) {
    if (!META_KEYS.has(key)) {
      result[key] = value
    }
  }
  return result
}

export async function assemblePack(
  tenantId: string,
  sections: SectionKey[],
  meta: { name: string; description: string; exportedBy: string },
): Promise<string> {
  const pack: ConfigPack = {
    version: 1,
    meta: {
      name: meta.name,
      description: meta.description,
      exportedAt: new Date().toISOString(),
      exportedBy: meta.exportedBy,
    },
  }

  for (const section of sections) {
    const data = await fetchSection(tenantId, section)
    if (data !== undefined) {
      pack[section] = data
    }
  }

  return `# Ellmgate Configuration Pack\n${stringify(pack, { lineWidth: 0, sortMapEntries: false })}`
}

async function fetchSection(tenantId: string, section: SectionKey): Promise<unknown> {
  switch (section) {
    case "personas": {
      const rows = await db()
        .select()
        .from(agentPersonaTable)
        .where(eq(agentPersonaTable.tenantId, tenantId))
        .catch(safeTableFallback([]))
      return rows.map((r) => stripMeta(r as unknown as Record<string, unknown>))
    }
    case "policies": {
      const rows = await db()
        .select()
        .from(policyTable)
        .where(eq(policyTable.tenantId, tenantId))
        .catch(safeTableFallback([]))
      return rows.map((r) => {
        const stripped = stripMeta(r as unknown as Record<string, unknown>)
        delete stripped.roleIds
        delete stripped.userIds
        return stripped
      })
    }
    case "skills": {
      const rows = await db()
        .select()
        .from(managedSkillTable)
        .where(eq(managedSkillTable.tenantId, tenantId))
        .catch(safeTableFallback([]))
      return rows.map((r) => stripMeta(r as unknown as Record<string, unknown>))
    }
    case "commands": {
      const rows = await db()
        .select()
        .from(managedCommandTable)
        .where(eq(managedCommandTable.tenantId, tenantId))
        .catch(safeTableFallback([]))
      return rows.map((r) => stripMeta(r as unknown as Record<string, unknown>))
    }
    case "securityConfig": {
      const rows = await db()
        .select()
        .from(securityConfigTable)
        .where(eq(securityConfigTable.tenantId, tenantId))
        .limit(1)
        .catch(safeTableFallback([]))
      return rows[0] ? securityConfigPackExport(stripMeta(rows[0] as unknown as Record<string, unknown>)) : undefined
    }
    case "webSearch": {
      const rows = await db()
        .select()
        .from(webSearchPolicyTable)
        .where(eq(webSearchPolicyTable.tenantId, tenantId))
        .limit(1)
        .catch(safeTableFallback([]))
      return rows[0] ? stripMeta(rows[0] as unknown as Record<string, unknown>) : undefined
    }
    case "memoryConfig":
      return exportPackMemoryConfig(tenantId).catch(safeTableFallback(undefined))
    case "memoryPolicy":
      return exportPackMemoryPolicy(tenantId)
    case "advisorConfig": {
      const rows = await db()
        .select()
        .from(advisorConfigTable)
        .where(eq(advisorConfigTable.tenantId, tenantId))
        .limit(1)
        .catch(safeTableFallback([]))
      return rows[0] ? stripMeta(rows[0] as unknown as Record<string, unknown>) : undefined
    }
    case "configLists": {
      const rows = await db()
        .select()
        .from(managedConfigListTable)
        .where(eq(managedConfigListTable.tenantId, tenantId))
        .catch(safeTableFallback([]))
      return rows.map((r) => stripMeta(r as unknown as Record<string, unknown>))
    }
    case "languagePolicy": {
      const stored = await loadLanguagePolicy(tenantId).catch(safeTableFallback(null))
      return stored?.configured ? stored.policy : undefined
    }
    case "agentsMdTemplates":
      return exportPackAgentsMdTemplates(tenantId).catch(safeTableFallback([]))
  }
}

const packEnvelopeSchema = z.object({
  version: z.literal(1),
  meta: z.object({
    name: z.string().default("Untitled"),
    description: z.string().default(""),
    exportedAt: z.string().default(""),
    exportedBy: z.string().default(""),
  }),
})

export function previewPack(
  yamlContent: string,
  currentMemory: MemoryConfig.Settings = MemoryConfig.DEFAULTS,
): PreviewResult {
  let parsed: Record<string, unknown>
  try {
    parsed = parse(yamlContent) as Record<string, unknown>
  } catch {
    throw new InvalidConfigPackYamlError()
  }

  if (!parsed || typeof parsed !== "object") {
    throw new InvalidConfigPackYamlError()
  }

  const envelope = packEnvelopeSchema.safeParse(parsed)
  if (!envelope.success) {
    const version = (parsed as Record<string, unknown>).version
    if (version !== undefined && version !== CONFIG_PACK_SUPPORTED_VERSION) {
      throw new UnsupportedConfigPackVersionError()
    }
    throw new InvalidConfigPackFormatError()
  }

  const sections: Partial<Record<SectionKey, PreviewSection>> = {}
  const unknownSections: string[] = []

  for (const key of Object.keys(parsed)) {
    if (key === "version" || key === "meta") continue

    if (isSectionKey(key)) {
      const value = parsed[key]
      if (Array.isArray(value)) {
        sections[key] = { count: value.length, valid: true, errors: [] }
      } else if (value !== null && typeof value === "object") {
        sections[key] = { count: 1, valid: true, errors: [] }
      } else {
        sections[key] = { count: 0, valid: false, errors: ["Expected array or object"] }
      }
    } else {
      unknownSections.push(key)
    }
  }

  return {
    version: 1,
    meta: envelope.data.meta,
    sections,
    unknownSections,
    warnings: packMemoryWarnings(parsed.memoryConfig, currentMemory),
  }
}

export async function applyPack(
  tenantId: string,
  yamlContent: string,
  selectedSections: SectionKey[],
  strategy: ConflictStrategy,
): Promise<Record<string, ApplyResult>> {
  return (await applyPackWithAudit(tenantId, yamlContent, selectedSections, strategy)).results
}

export async function applyPackWithAudit(
  tenantId: string,
  yamlContent: string,
  selectedSections: SectionKey[],
  strategy: ConflictStrategy,
): Promise<PackApplyOutcome> {
  let parsed: Record<string, unknown>
  try {
    parsed = parse(yamlContent) as Record<string, unknown>
  } catch {
    throw new InvalidConfigPackYamlError()
  }
  if (!parsed || typeof parsed !== "object") throw new InvalidConfigPackYamlError()

  const results: Record<string, ApplyResult> = {}
  let memoryAudit: MemoryConfigAuditDetails | null = null

  for (const section of selectedSections) {
    const data = parsed[section]
    if (data === undefined) {
      results[section] = { created: 0, updated: 0, skipped: 0, errors: ["Section not found in pack"] }
      continue
    }
    if (section === "memoryConfig") {
      const applied = await applyPackMemoryConfig(tenantId, data, strategy)
      results[section] = applied.result
      memoryAudit = applied.audit
      continue
    }
    results[section] = await applySection(tenantId, section, data, strategy)
  }

  return { results, memoryAudit }
}

async function applySection(
  tenantId: string,
  section: SectionKey,
  data: unknown,
  strategy: ConflictStrategy,
): Promise<ApplyResult> {
  switch (section) {
    case "personas":
      return applyCollectionRows(tenantId, data, personaPackAdapter, strategy)
    case "policies":
      return applyCollectionRows(tenantId, data, policyPackAdapter, strategy)
    case "skills":
      return applyCollectionRows(tenantId, data, skillPackAdapter, strategy)
    case "commands":
      return applyCollectionRows(tenantId, data, commandPackAdapter, strategy)
    case "configLists":
      return applyCollectionRows(tenantId, data, configListPackAdapter, strategy)
    case "securityConfig":
      return applySecurityConfigSection(tenantId, data, strategy)
    case "webSearch":
      return applySingletonRow(tenantId, data, webSearchPackAdapter, strategy)
    case "memoryConfig":
      return (await applyPackMemoryConfig(tenantId, data, strategy)).result
    case "memoryPolicy":
      return applyPackMemoryPolicy(tenantId, data, strategy)
    case "advisorConfig":
      return applyAdvisorConfigSection(tenantId, data, strategy)
    case "languagePolicy":
      return applyLanguagePolicySection(tenantId, data, strategy)
    case "agentsMdTemplates":
      return applyPackAgentsMdTemplates(tenantId, data, strategy)
  }
}

export const SECURITY_SECTION_UNLICENSED_NOTE =
  "Security policies require an Enterprise license. The security section was skipped and nothing was imported."

export const ADVISOR_SECTION_UNLICENSED_NOTE =
  "The Advisor requires an Enterprise license. The advisor section was skipped and nothing was imported."

function skippedWithNote(note: string): ApplyResult {
  return { created: 0, updated: 0, skipped: 1, errors: [], notes: [note] }
}

async function applySecurityConfigSection(
  tenantId: string,
  data: unknown,
  strategy: ConflictStrategy,
): Promise<ApplyResult> {
  if (await keepsExistingSettings(tenantId, data, securityConfigPackAdapter, strategy)) return existingSettingsKept()
  const license = await getEffectiveLicenseContext(tenantId)
  if (!hasLicenseFeature(license, "basicSecretScanning")) return skippedWithNote(SECURITY_SECTION_UNLICENSED_NOTE)
  const policies = await loadOptionalSecurityPolicies()
  if (!policies) return skippedWithNote(SECURITY_SECTION_UNLICENSED_NOTE)
  return policies.applyConfigPackSection(
    { tenantId, licence: { features: license.features }, data },
    {
      ...createSecurityPoliciesHost(),
      applySecurityRow: (target, rawData) => applySingletonRow(target, rawData, securityConfigPackAdapter, strategy),
    },
  )
}

async function applyAdvisorConfigSection(
  tenantId: string,
  data: unknown,
  strategy: ConflictStrategy,
): Promise<ApplyResult> {
  if (await keepsExistingSettings(tenantId, data, advisorConfigPackAdapter, strategy)) return existingSettingsKept()
  const license = await getEffectiveLicenseContext(tenantId)
  if (!hasLicenseFeature(license, "advisor")) return skippedWithNote(ADVISOR_SECTION_UNLICENSED_NOTE)
  return applySingletonRow(tenantId, data, advisorConfigPackAdapter, strategy)
}

const PackLanguagePolicy = z
  .object({
    language: LanguagePolicy.Language.optional(),
    spelling: LanguagePolicy.Spelling.nullable().optional(),
    formality: LanguagePolicy.Formality.optional(),
    forbiddenCharacters: LanguagePolicy.Update.shape.forbiddenCharacters,
    forbiddenPhrases: LanguagePolicy.Update.shape.forbiddenPhrases,
    styleGuide: LanguagePolicy.Update.shape.styleGuide,
    enabled: z.boolean().optional(),
  })
  .strip()

export function parsePackLanguagePolicy(rawData: unknown): LanguagePolicy.Managed {
  const parsed = PackLanguagePolicy.safeParse(rawData)
  if (!parsed.success) {
    throw new Error(
      `Invalid language policy: ${parsed.error.issues.map((issue) => issue.path.join(".") || issue.message).join(", ")}`,
    )
  }
  return LanguagePolicy.applyUpdate(LanguagePolicy.DEFAULTS, parsed.data)
}

async function applyLanguagePolicySection(
  tenantId: string,
  rawData: unknown,
  strategy: ConflictStrategy,
): Promise<ApplyResult> {
  if (!rawData || typeof rawData !== "object" || Array.isArray(rawData)) {
    return { created: 0, updated: 0, skipped: 0, errors: ["Expected an object"] }
  }
  try {
    const policy = parsePackLanguagePolicy(rawData)
    if (strategy === "skip") {
      return (await createLanguagePolicyIfAbsent(tenantId, policy))
        ? { created: 1, updated: 0, skipped: 0, errors: [] }
        : existingSettingsKept()
    }
    const change = await replaceLanguagePolicy(tenantId, policy)
    return change.created
      ? { created: 1, updated: 0, skipped: 0, errors: [] }
      : { created: 0, updated: 1, skipped: 0, errors: [] }
  } catch (e) {
    return { created: 0, updated: 0, skipped: 0, errors: [e instanceof Error ? e.message : "unknown error"] }
  }
}
