import { and, eq, sql } from "drizzle-orm"
import { AdvisorConfig } from "@vindcom/platform-core/schemas/advisor-config"
import { CanarySettings } from "@vindcom/platform-core/schemas/canary-settings"
import { DocumentSettings } from "@vindcom/platform-core/schemas/document-settings"
import { MemoryConfig } from "@vindcom/platform-core/schemas/memory-config"
import { ObservabilityRetention } from "@vindcom/platform-core/schemas/observability-retention"
import { ShadowAiAssessment } from "@vindcom/platform-core/schemas/shadow-ai-assessment"
import { WebSearchPolicy } from "@vindcom/platform-core/schemas/web-search-policy"
import { ApiError } from "@vindcom/platform-core/http/api-error"
import type {
  ObservabilityRouteContext,
  ObservabilityRouteHandler,
} from "@vindcom/platform-core/enterprise-contracts/observability-console"
import { z } from "zod"
import { db } from "#db"
import {
  advisorConfigTable,
  documentSettingsTable,
  managedConfigListTable,
  memoryConfigTable,
  observabilityRetentionTable,
  webSearchPolicyTable,
} from "#schema"
import { ConfigLists } from "#lib/config-lists.ts"
import { resolveActorUserId } from "../../actor-user"
import { requireRole, validateCsrf, type AuthContext } from "../../auth"
import { assertCanaryEmailUpdate } from "../../canary-email-recipients"
import { ConfigPublisher } from "../../config-publisher"
import { requirePermission } from "../../department-auth"
import { readDocumentSettings, saveDocumentSettings } from "../../document-settings-store"
import { resolveAdminActor } from "../../enrollment/admin-actor"
import { requireObservabilityConsole } from "../../enterprise/loaders/observability-console"
import { loadSecurityPolicies } from "../../enterprise/loaders/security-policies"
import { loadShadowAi } from "../../enterprise/loaders/shadow-ai"
import { requireLicenseFeature } from "../../license-features"
import { loadMemoryConfig, saveMemoryConfig } from "../../memory-config-store"
import { requireAlertsObservabilityLicense, requireObservabilityLicense } from "../../observability-license"
import { loadRetentionPolicy } from "../../observability-retention-policy"
import { observabilityRouteContext } from "../../observability-route"
import { CatalogueEntryBody } from "../../shadow-ai-catalogue-http"
import { readWebSearchPolicy, saveWebSearchPolicy } from "../../web-search-policy-store"
import { ConsoleRestore } from "../target"

const ANY_VERSION = { kind: "any" } as const

const ADVISOR_FIELDS = [
  "enabled",
  "sensitivity",
  "checkCategories",
  "safeCommandCategories",
  "model",
  "maxTokens",
  "highRiskTools",
] as const

const WEB_SEARCH_FIELDS = [
  "mode",
  "blockedDomains",
  "blockedCategories",
  "allowedDomains",
  "enabled",
  "enforcement",
  "recordSearchTerms",
  "allowLocalServices",
] as const

const MEMORY_FIELDS = [
  "autoCompaction",
  "outputPruning",
  "compactionThresholdPercent",
  "compactionModel",
  "localSessionRetentionDays",
  "gatewaySessionRetentionDays",
  "personalisationEnabled",
  "maxMemoriesPerUser",
  "memoryRetentionDays",
  "autoExtractMemories",
] as const

const CANARY_FIELDS = ["rotationDays", "watchDays"] as const

const RETENTION_FIELDS = ["applicationLogDays", "traceSpanDays", "auditTrailDays"] as const

const ALERT_RULE_FIELDS = [
  "name",
  "description",
  "ruleType",
  "threshold",
  "windowMinutes",
  "enabled",
  "cooldownMinutes",
  "config",
] as const

const NO_LONGER_EXISTS = "The setting no longer exists, so this version cannot be restored"

function gone(): ApiError {
  return new ApiError(409, NO_LONGER_EXISTS, "restore_unsupported")
}

async function noPublish(): Promise<void> {}

function publisher(source: string): (tenantId: string) => Promise<void> {
  return (tenantId) => ConfigPublisher.publishConfigChanged(tenantId, source)
}

async function lockEnterpriseRows(table: string, tenantId: string, column: string, key: string): Promise<void> {
  await db().execute(
    sql`SELECT 1 FROM ${sql.identifier(table)} WHERE tenant_id = ${tenantId} AND ${sql.identifier(column)} = ${key} FOR UPDATE`,
  )
}

async function lockAdvisory(key: string): Promise<void> {
  await db().execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`)
}

function withCsrf(permission: string): ConsoleRestore.Target["authorize"] {
  return async (request) => {
    const auth = await requireRole(request, permission)
    if (auth.session) validateCsrf(request, auth.session)
    return auth
  }
}

function licensed(permission: string, feature: Parameters<typeof requireLicenseFeature>[1]): ConsoleRestore.Target["authorize"] {
  return async (request) => {
    const auth = await requireRole(request, permission)
    await requireLicenseFeature(auth.tenantId, feature)
    return auth
  }
}

type AdvisorRow = typeof advisorConfigTable.$inferSelect

function advisorView(row: AdvisorRow): Record<string, unknown> {
  return ConsoleRestore.pickDefined(row, ADVISOR_FIELDS)
}

async function advisorRow(tenantId: string): Promise<AdvisorRow | undefined> {
  const [row] = await db().select().from(advisorConfigTable).where(eq(advisorConfigTable.tenantId, tenantId)).limit(1)
  return row
}

async function writeAdvisor(tenantId: string, update: AdvisorConfig.Update, existing: boolean): Promise<AdvisorRow> {
  const insertDefaults = {
    tenantId,
    enabled: update.enabled ?? AdvisorConfig.DEFAULTS.enabled,
    sensitivity: update.sensitivity ?? AdvisorConfig.DEFAULTS.sensitivity,
    checkCategories: update.checkCategories ?? AdvisorConfig.DEFAULTS.checkCategories,
    safeCommandCategories: update.safeCommandCategories ?? AdvisorConfig.DEFAULTS.safeCommandCategories,
    model: update.model ?? AdvisorConfig.DEFAULTS.model,
    maxTokens: update.maxTokens ?? AdvisorConfig.DEFAULTS.maxTokens,
    highRiskTools: update.highRiskTools ?? AdvisorConfig.DEFAULTS.highRiskTools,
  }
  const updateSet = Object.fromEntries(Object.entries(update).filter(([, value]) => value !== undefined))
  await db()
    .insert(advisorConfigTable)
    .values(insertDefaults)
    .onConflictDoUpdate({ target: advisorConfigTable.tenantId, set: existing ? updateSet : insertDefaults })
  const saved = await advisorRow(tenantId)
  if (!saved) throw new Error("Advisor configuration was not saved")
  return saved
}

const advisorConfig: ConsoleRestore.Target = {
  resource: "advisor_config",
  authorize: licensed("manage_security", "advisor"),
  fields: ADVISOR_FIELDS,
  secretFields: [],
  recreate: false,
  current: async (tenantId) => {
    await ConsoleRestore.lockRows(advisorConfigTable, eq(advisorConfigTable.tenantId, tenantId))
    const row = await advisorRow(tenantId)
    return row ? advisorView(row) : null
  },
  apply: async ({ actor, values }) => {
    const update = ConsoleRestore.parse(AdvisorConfig.Update.strict(), values)
    const previous = await advisorRow(actor.tenantId)
    const saved = await writeAdvisor(actor.tenantId, update, previous !== undefined)
    return { before: previous ? advisorView(previous) : null, after: advisorView(saved) }
  },
  publish: publisher("advisor"),
}

const documentSettings: ConsoleRestore.Target = {
  resource: "document_settings",
  authorize: withCsrf("manage_security"),
  fields: ["pagePreviewsToModel"],
  secretFields: [],
  recreate: false,
  current: async (tenantId) => {
    await ConsoleRestore.lockRows(documentSettingsTable, eq(documentSettingsTable.tenantId, tenantId))
    return (await readDocumentSettings(tenantId)).view
  },
  apply: async ({ actor, values }) => {
    const update = ConsoleRestore.parse(DocumentSettings.Update, values)
    const admin = await resolveAdminActor(actor)
    const saved = await saveDocumentSettings(actor.tenantId, ANY_VERSION, update, admin.userUuid)
    return { before: saved.before, after: saved.view }
  },
  publish: publisher("document-settings"),
}

const webSearchPolicy: ConsoleRestore.Target = {
  resource: "web_search_policy",
  authorize: withCsrf("manage_ai"),
  fields: WEB_SEARCH_FIELDS,
  secretFields: [],
  recreate: false,
  current: async (tenantId) => {
    await ConsoleRestore.lockRows(webSearchPolicyTable, eq(webSearchPolicyTable.tenantId, tenantId))
    return (await readWebSearchPolicy(tenantId)).view
  },
  apply: async ({ actor, values }) => {
    const update = ConsoleRestore.parse(WebSearchPolicy.Update.strict(), values)
    const saved = await saveWebSearchPolicy(actor.tenantId, ANY_VERSION, {
      ...update,
      ...(update.blockedDomains ? { blockedDomains: [...update.blockedDomains] } : {}),
      ...(update.blockedCategories ? { blockedCategories: [...update.blockedCategories] } : {}),
      ...(update.allowedDomains ? { allowedDomains: [...update.allowedDomains] } : {}),
    })
    return { before: saved.previous, after: saved.view }
  },
  publish: publisher("web-search"),
}

const memory: ConsoleRestore.Target = {
  resource: "memory",
  authorize: ConsoleRestore.permission("manage_ai"),
  fields: MEMORY_FIELDS,
  secretFields: [],
  recreate: false,
  current: async (tenantId) => {
    await ConsoleRestore.lockRows(memoryConfigTable, eq(memoryConfigTable.tenantId, tenantId))
    return loadMemoryConfig(tenantId)
  },
  apply: async ({ actor, values }) => {
    const update = ConsoleRestore.parse(MemoryConfig.Update.strict(), values)
    const change = await saveMemoryConfig(actor.tenantId, update, { gatewayRetentionConfirmed: false })
    return { before: change.before, after: change.after }
  },
  publish: publisher("memory"),
}

function configListKey(resourceKey: string): ConfigLists.Key {
  const parsed = ConfigLists.Key.safeParse(resourceKey)
  if (!parsed.success) throw new ApiError(409, "This version names no config list", "restore_unsupported")
  return parsed.data
}

async function configListRow(tenantId: string, key: ConfigLists.Key) {
  const [row] = await db()
    .select({ id: managedConfigListTable.id, entries: managedConfigListTable.entries })
    .from(managedConfigListTable)
    .where(and(eq(managedConfigListTable.tenantId, tenantId), eq(managedConfigListTable.configKey, key)))
    .limit(1)
  return row
}

function configListTarget(resource: string, keyOf: (resourceKey: string) => ConfigLists.Key): ConsoleRestore.Target {
  return {
    resource,
    authorize: ConsoleRestore.permission("manage_ai"),
    fields: ["entries"],
    secretFields: [],
    recreate: false,
    current: async (tenantId, resourceKey) => {
      const key = keyOf(resourceKey)
      await ConsoleRestore.lockRows(
        managedConfigListTable,
        and(eq(managedConfigListTable.tenantId, tenantId), eq(managedConfigListTable.configKey, key)),
      )
      const row = await configListRow(tenantId, key)
      return row ? { entries: row.entries } : null
    },
    apply: async ({ actor, resourceKey, values }) => {
      const key = keyOf(resourceKey)
      const { entries } = ConsoleRestore.parse(ConfigLists.Replacement[key], values)
      const existing = await configListRow(actor.tenantId, key)
      if (!existing) throw gone()
      await db().update(managedConfigListTable).set({ entries }).where(eq(managedConfigListTable.id, existing.id))
      return { before: { entries: existing.entries }, after: { entries } }
    },
    publish: publisher("config-lists"),
  }
}

const configListTargets: readonly ConsoleRestore.Target[] = [configListTarget("config-lists", configListKey)]

const catalogueEntry: ConsoleRestore.Target = {
  resource: "shadow_ai_catalogue_entry",
  authorize: licensed("manage_security", "shadowAi"),
  fields: ["entry"],
  secretFields: [],
  recreate: false,
  current: async (tenantId, resourceKey) => {
    const id = ConsoleRestore.key(resourceKey)
    await lockEnterpriseRows("shadow_ai_catalogue_entry", tenantId, "id", id)
    const records = await (await loadShadowAi()).listCatalogueEntries(tenantId)
    return records.find((record) => record.id === id) ?? null
  },
  apply: async ({ actor, resourceKey, values, current }) => {
    const { entry } = ConsoleRestore.parse(CatalogueEntryBody, { entry: values.entry })
    const record = await (await loadShadowAi()).updateCatalogueEntry({
      tenantId: actor.tenantId,
      userId: await resolveActorUserId(actor),
      id: ConsoleRestore.key(resourceKey),
      entry,
    })
    if (!record) throw gone()
    return { before: current, after: record }
  },
  publish: noPublish,
}

function catalogueLockKey(tenantId: string): string {
  return `shadow_ai_catalogue:${tenantId}`
}

function verdictCatalogueId(resourceKey: string): string {
  const parsed = ShadowAiAssessment.ClassifiableId.safeParse(resourceKey)
  if (!parsed.success) throw new ApiError(409, "This version names no catalogue entry", "restore_unsupported")
  return parsed.data
}

async function currentVerdict(tenantId: string, catalogueId: string) {
  const verdicts = await (await loadShadowAi()).listVerdicts(tenantId)
  return verdicts.find((verdict) => verdict.catalogueId === catalogueId) ?? null
}

const verdict: ConsoleRestore.Target = {
  resource: "shadow_ai_verdict",
  authorize: licensed("manage_security", "shadowAi"),
  fields: ["decision"],
  secretFields: [],
  recreate: true,
  current: async (tenantId, resourceKey) => {
    await lockAdvisory(catalogueLockKey(tenantId))
    return currentVerdict(tenantId, verdictCatalogueId(resourceKey))
  },
  apply: async ({ actor, resourceKey, values }) => {
    const catalogueId = verdictCatalogueId(resourceKey)
    const previous = await currentVerdict(actor.tenantId, catalogueId)
    const body = ConsoleRestore.parse(ShadowAiAssessment.VerdictBody, {
      decision: values.decision,
      ...(previous?.reason !== undefined ? { reason: previous.reason } : {}),
    })
    const record = await (await loadShadowAi()).setVerdict({
      tenantId: actor.tenantId,
      userId: await resolveActorUserId(actor),
      catalogueId,
      decision: body.decision,
      reason: body.reason,
    })
    return { before: previous, after: record }
  },
  publish: noPublish,
}

const canarySettings: ConsoleRestore.Target = {
  resource: "canary_settings",
  authorize: licensed("manage_security", "basicSecretScanning"),
  fields: CANARY_FIELDS,
  secretFields: ["webhook"],
  recreate: false,
  current: async (tenantId) => {
    await lockEnterpriseRows("canary_setting", tenantId, "tenant_id", tenantId)
    return (await loadSecurityPolicies()).canarySettings(tenantId)
  },
  apply: async ({ actor, values }) => {
    const update = ConsoleRestore.parse(CanarySettings.Update, ConsoleRestore.pickDefined(values, CANARY_FIELDS))
    await assertCanaryEmailUpdate(actor, update)
    const change = await (await loadSecurityPolicies()).updateCanarySettings(
      actor.tenantId,
      update,
      await resolveActorUserId(actor),
    )
    return { before: change.before, after: change.after }
  },
  publish: noPublish,
}

const ModuleErrorBody = z.object({
  error: z.object({ message: z.string().optional(), code: z.string().optional() }).optional(),
})

async function moduleData(response: Response): Promise<unknown> {
  if (response.ok) return z.object({ data: z.unknown() }).parse(await response.json()).data
  const parsed = ModuleErrorBody.safeParse(await response.json().catch(() => ({})))
  const message = parsed.success ? (parsed.data.error?.message ?? "") : ""
  if (response.status === 400 || response.status === 422) throw ConsoleRestore.invalid(message || undefined)
  if (response.status === 404) throw gone()
  throw new ApiError(response.status, message || "The setting could not be restored")
}

function moduleRequest(origin: Request, path: string, method: string, body?: unknown): Request {
  return new Request(new URL(path, origin.url), {
    method,
    headers: { "Content-Type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
}

function actorContext(
  actor: AuthContext,
  request: Request,
  params: Readonly<Record<string, string>>,
): ObservabilityRouteContext {
  const context = observabilityRouteContext({ request, url: new URL(request.url), params }, actor)
  return { ...context, audit: async () => undefined }
}

function denied(): Promise<never> {
  return Promise.reject(new ApiError(403, "This request is not allowed"))
}

function systemContext(tenantId: string, request: Request, params: Readonly<Record<string, string>>): ObservabilityRouteContext {
  return {
    request,
    url: new URL(request.url),
    params,
    tenantId,
    userId: "",
    email: "",
    permissionFlags: async () => ({}),
    observabilityAccess: denied,
    evidenceAccess: denied,
    audit: async () => undefined,
  }
}

async function runModule(handler: ObservabilityRouteHandler, context: ObservabilityRouteContext): Promise<unknown> {
  return moduleData(await handler(context))
}

const SYSTEM_ORIGIN = "http://localhost/"

const observabilityRetention: ConsoleRestore.Target = {
  resource: "observability_retention",
  authorize: async (request) => {
    const auth = await requireRole(request, "manage_platform")
    await requireObservabilityLicense(auth.tenantId)
    return auth
  },
  fields: RETENTION_FIELDS,
  secretFields: [],
  recreate: false,
  current: async (tenantId) => {
    await ConsoleRestore.lockRows(observabilityRetentionTable, eq(observabilityRetentionTable.tenantId, tenantId))
    return (await loadRetentionPolicy(tenantId)).policy
  },
  apply: async ({ actor, request, values }) => {
    const policy = ConsoleRestore.parse(ObservabilityRetention.Policy, values)
    const before = (await loadRetentionPolicy(actor.tenantId)).policy
    const save = (await requireObservabilityConsole()).retentionPolicy.save
    const synthetic = moduleRequest(request, "/api/v1/observability/retention", "PATCH", policy)
    await runModule(save, actorContext(actor, synthetic, {}))
    return { before, after: (await loadRetentionPolicy(actor.tenantId)).policy }
  },
  publish: noPublish,
}

const AlertRuleView = z.record(z.string(), z.unknown())

async function alertRule(tenantId: string, id: string): Promise<Record<string, unknown> | null> {
  const detail = (await requireObservabilityConsole()).alerts.rules.detail
  const request = moduleRequest(new Request(SYSTEM_ORIGIN), `/api/v1/observability/alerts/${id}`, "GET")
  try {
    return AlertRuleView.parse(await runModule(detail, systemContext(tenantId, request, { id })))
  } catch (error) {
    if (error instanceof ApiError && error.code === "restore_unsupported") return null
    throw error
  }
}

const alertRuleTarget: ConsoleRestore.Target = {
  resource: "alert_rule",
  authorize: async (request) => {
    const auth = await requirePermission(request, "manage_observability_dashboards")
    await requireAlertsObservabilityLicense(auth.tenantId)
    return auth
  },
  fields: ALERT_RULE_FIELDS,
  secretFields: [],
  recreate: false,
  current: async (tenantId, resourceKey) => {
    const id = ConsoleRestore.key(resourceKey)
    await lockEnterpriseRows("alert_rule", tenantId, "id", id)
    return alertRule(tenantId, id)
  },
  apply: async ({ actor, request, resourceKey, values, current }) => {
    const id = ConsoleRestore.key(resourceKey)
    const update = (await requireObservabilityConsole()).alerts.rules.update
    const body = ConsoleRestore.pickDefined(values, ALERT_RULE_FIELDS)
    const synthetic = moduleRequest(request, `/api/v1/observability/alerts/${id}`, "PATCH", body)
    const after = AlertRuleView.parse(await runModule(update, actorContext(actor, synthetic, { id })))
    return { before: current, after }
  },
  publish: noPublish,
}

export const settingsRestoreTargets: readonly ConsoleRestore.Target[] = [
  advisorConfig,
  documentSettings,
  webSearchPolicy,
  memory,
  ...configListTargets,
  catalogueEntry,
  verdict,
  canarySettings,
  observabilityRetention,
  alertRuleTarget,
]
