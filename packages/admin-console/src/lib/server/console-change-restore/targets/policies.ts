import { z } from "zod"
import { and, eq } from "drizzle-orm"
import { db } from "#db"
import { policyBlockSettingsTable, policyTable, securityConfigTable } from "#schema"
import { ApiError } from "@vindcom/platform-core/http/api-error"
import { PolicyBlock } from "@vindcom/platform-core/schemas/policy-block"
import { PolicyRuleId } from "@vindcom/platform-core/schemas/policy-rule-id"
import { SecurityConfig } from "@vindcom/platform-core/schemas/security-config"
import { precedenceOrder } from "#lib/policy-order.ts"
import { PolicyType } from "#lib/policy-type.ts"
import { assertAttachmentPolicyUntargeted } from "../../attachment-policy-rules"
import { isUuid } from "../../audit-target"
import { requireRole, type AuthContext } from "../../auth"
import { ConfigPublisher } from "../../config-publisher"
import { assertSavableContentFilterPolicy } from "../../content-filter-rules"
import { resolveAdminActor } from "../../enrollment/admin-actor"
import { createSecurityPoliciesHost } from "../../enterprise/hosts/security-policies-host"
import { loadSecurityPolicies } from "../../enterprise/loaders/security-policies"
import { getEffectiveLicenseContext, requireLicenseFeature } from "../../license-features"
import { loadPolicyBlockSettings, savePolicyBlockSettings } from "../../policy-block-settings"
import { PolicyControlsInput, PolicyOnBlockInput, assertControlsAllowed } from "../../policy-controls-validation"
import { assertPriorityFree, priorityForCreate, reorderPolicies, withPriorityConflict } from "../../policy-priority"
import { ruleIdAuditDetails } from "../../policy-rule-id-store"
import { assignRuleIds, carriesRuleIds, isRuleRecord, storedRuleIds, type RuleRecord } from "../../policy-rule-ids"
import { PolicyRuleInput, savablePolicyRules } from "../../policy-rule-validation"
import {
  PolicyRoleTargets,
  PolicyUserTargets,
  assertPolicyTargetsInTenant,
  policyTargetAuditDetails,
} from "../../policy-targets"
import { ConsoleRestore } from "../target"
import { EditionLimitGuard } from "#lib/server/edition-limit-guard.ts"

export const POLICY_ORDER_KEY = "order"

const POLICY_FIELDS = ["name", "type", "rules", "controls", "onBlock", "roleIds", "userIds", "priority", "enabled"] as const

const ORDER_FIELDS = ["order"] as const

const BLOCK_FIELDS = ["default", "allowPolicyOverride", "perTurnLimit", "perSessionLimit"] as const

const SECURITY_FIELDS = [
  "enabled",
  "secretScanning",
  "injectionDetection",
  "canaryTokensEnabled",
  "canaryTokensAction",
  "termMasking",
  "pciProtection",
  "piiProtection",
  "shadowAiDiscovery",
  "storeTraceSpans",
  "allowOpenTelemetryExport",
  "allowOperationalLogExport",
  "allowObservabilityContentAccess",
  "siemExportEnabled",
  "siemExportIntervalMinutes",
  "redactToolOutputSecrets",
] as const

const SECURITY_SECRET_FIELDS = ["siemExportWebhookUrl"] as const

const PolicyValues = z.strictObject({
  name: z.string().min(1).max(255),
  type: PolicyType,
  rules: z.array(PolicyRuleInput),
  controls: PolicyControlsInput,
  onBlock: PolicyOnBlockInput,
  roleIds: PolicyRoleTargets,
  userIds: PolicyUserTargets,
  priority: z.number().int().min(0),
  enabled: z.boolean(),
})

const PolicyUpdateValues = PolicyValues.partial()

const PolicyOrderValues = z.strictObject({
  order: z
    .array(z.string().uuid())
    .min(1)
    .max(1000)
    .refine((ids) => new Set(ids).size === ids.length, "A policy can appear in the order once"),
})

type PolicyRow = typeof policyTable.$inferSelect

type PolicyUpdate = z.infer<typeof PolicyUpdateValues>

async function asRestoreInvalid<T>(check: () => Promise<T> | T): Promise<T> {
  try {
    return await check()
  } catch (error) {
    if (error instanceof ApiError && error.status === 400) {
      throw ConsoleRestore.invalid(error.message, { ...(error.details ?? {}) })
    }
    throw error
  }
}

function policyIdOf(resourceKey: string): string {
  if (!isUuid(resourceKey)) throw new ApiError(409, "This version names no policy to restore", "restore_unsupported")
  return resourceKey
}

async function otherPoliciesRuleIds(tenantId: string, policyId: string): Promise<ReadonlySet<string>> {
  const rows = await db()
    .select({ id: policyTable.id, rules: policyTable.rules })
    .from(policyTable)
    .where(eq(policyTable.tenantId, tenantId))
  return new Set(rows.filter((row) => row.id !== policyId).flatMap((row) => storedRuleIds(row.rules)))
}

function withoutRuleId(rule: RuleRecord): RuleRecord {
  return Object.fromEntries(Object.entries(rule).filter(([key]) => key !== "ruleId"))
}

export function claimableRuleIds(rules: readonly RuleRecord[], others: ReadonlySet<string>): RuleRecord[] {
  return rules.reduce<{ readonly seen: ReadonlySet<string>; readonly rules: RuleRecord[] }>(
    (state, rule) => {
      const ruleId = PolicyRuleId.of(rule)
      if (ruleId === undefined) return { ...state, rules: [...state.rules, rule] }
      if (others.has(ruleId) || state.seen.has(ruleId)) return { ...state, rules: [...state.rules, withoutRuleId(rule)] }
      return { seen: new Set([...state.seen, ruleId]), rules: [...state.rules, rule] }
    },
    { seen: new Set(), rules: [] },
  ).rules
}

export async function restoredRuleIds(
  tenantId: string,
  policyId: string,
  type: string,
  rules: readonly Record<string, unknown>[],
  stored: unknown,
): Promise<Record<string, unknown>[]> {
  if (!carriesRuleIds(type) || rules.length === 0) return [...rules]
  const others = await otherPoliciesRuleIds(tenantId, policyId)
  const prepared = claimableRuleIds(rules, others)
  const supplied = new Set(prepared.flatMap((rule) => PolicyRuleId.of(rule) ?? []))
  const own = (Array.isArray(stored) ? stored : []).filter((rule): rule is RuleRecord => {
    const ruleId = isRuleRecord(rule) ? PolicyRuleId.of(rule) : undefined
    return ruleId !== undefined && !others.has(ruleId) && !supplied.has(ruleId)
  })
  const assignment = assignRuleIds(prepared, [...own, ...prepared.filter((rule) => PolicyRuleId.of(rule) !== undefined)])
  if (assignment.problems.length > 0) throw ConsoleRestore.invalid("The recorded rule ids could not be restored")
  return assignment.rules.map((rule) => ({ ...rule }))
}

type CheckedPolicy = {
  readonly type: string
  readonly rules: Record<string, unknown>[]
}

async function checkedPolicy(
  tenantId: string,
  policyId: string,
  values: PolicyUpdate,
  current: PolicyRow | null,
): Promise<CheckedPolicy> {
  const type = values.type ?? current?.type ?? ""
  const rules = values.rules ?? current?.rules ?? []
  const roleIds = values.roleIds ?? current?.roleIds ?? []
  const userIds = values.userIds ?? current?.userIds ?? []
  const controls = values.controls ?? current?.controls ?? []
  const savable = await asRestoreInvalid(() => {
    assertSavableContentFilterPolicy(type, rules)
    assertAttachmentPolicyUntargeted(type, roleIds, userIds)
    assertControlsAllowed(type, controls)
    return savablePolicyRules(type, rules)
  })
  await asRestoreInvalid(() => assertPolicyTargetsInTenant(tenantId, { roleIds, userIds }))
  return { type, rules: await restoredRuleIds(tenantId, policyId, type, savable, current?.rules ?? []) }
}

async function lockedPolicy(tenantId: string, policyId: string): Promise<PolicyRow | null> {
  await ConsoleRestore.lockRows(policyTable, and(eq(policyTable.id, policyId), eq(policyTable.tenantId, tenantId)))
  const [row] = await db()
    .select()
    .from(policyTable)
    .where(and(eq(policyTable.id, policyId), eq(policyTable.tenantId, tenantId)))
    .limit(1)
  return row ?? null
}

async function lockedOrder(tenantId: string): Promise<{ readonly order: string[] }> {
  const rows = await db()
    .select({ id: policyTable.id, name: policyTable.name, type: policyTable.type, priority: policyTable.priority })
    .from(policyTable)
    .where(eq(policyTable.tenantId, tenantId))
    .for("update")
  return { order: precedenceOrder(rows).map((row) => row.id) }
}

async function updatePolicy(
  tenantId: string,
  policyId: string,
  values: PolicyUpdate,
  current: PolicyRow,
): Promise<ConsoleRestore.Applied> {
  const checked = await checkedPolicy(tenantId, policyId, values, current)
  const priority = values.priority ?? current.priority
  await assertPriorityFree(tenantId, checked.type, priority, policyId)
  const [updated] = await withPriorityConflict(priority, () =>
    db()
      .update(policyTable)
      .set({ ...values, rules: checked.rules })
      .where(and(eq(policyTable.id, policyId), eq(policyTable.tenantId, tenantId)))
      .returning(),
  )
  if (!updated) throw ConsoleRestore.staleWrite()
  return {
    before: current,
    after: updated,
    details: { ...policyTargetAuditDetails(values), ...ruleIdAuditDetails(current.rules, updated.rules) },
  }
}

async function recreatePolicy(tenantId: string, policyId: string, values: ConsoleRestore.Values): Promise<ConsoleRestore.Applied> {
  const parsed = ConsoleRestore.parse(PolicyValues, values)
  const checked = await checkedPolicy(tenantId, policyId, parsed, null)
  const priority = await priorityForCreate(tenantId, checked.type, parsed.priority)
  const [created] = await db().transaction(async (tx) => {
    await EditionLimitGuard.assertCanAdd(tx, tenantId, "policies", [parsed.name])
    return withPriorityConflict(priority, () =>
      tx
        .insert(policyTable)
        .values({ ...parsed, id: policyId, tenantId, rules: checked.rules, priority })
        .onConflictDoNothing({ target: policyTable.id })
        .returning(),
    )
  })
  if (!created) {
    throw new ApiError(409, "The deleted policy's id is in use, so it cannot be recreated", "restore_unsupported")
  }
  return {
    before: null,
    after: created,
    details: { ...policyTargetAuditDetails(parsed), ...ruleIdAuditDetails([], created.rules) },
  }
}

async function restoreOrder(tenantId: string, values: ConsoleRestore.Values): Promise<ConsoleRestore.Applied> {
  const parsed = ConsoleRestore.parse(PolicyOrderValues, values)
  const result = await reorderPolicies(tenantId, parsed.order)
  return {
    before: { order: result.before },
    after: { order: result.after },
    details: { moved: result.moved.map((change) => ({ policyId: change.id, from: change.from, to: change.to })) },
  }
}

function isPolicyRow(value: ConsoleRestore.Source | null): value is PolicyRow {
  return value !== null && "id" in value && "rules" in value
}

async function restorePolicy(input: ConsoleRestore.Input): Promise<ConsoleRestore.Applied> {
  const tenantId = input.actor.tenantId
  if (input.resourceKey === POLICY_ORDER_KEY) return restoreOrder(tenantId, input.values)
  const policyId = policyIdOf(input.resourceKey)
  if (!isPolicyRow(input.current)) return recreatePolicy(tenantId, policyId, input.values)
  return updatePolicy(tenantId, policyId, ConsoleRestore.parse(PolicyUpdateValues, input.values), input.current)
}

async function publishPolicies(tenantId: string): Promise<void> {
  await ConfigPublisher.publishConfigChanged(tenantId, "policies")
}

const policies: ConsoleRestore.Target = {
  resource: "policies",
  authorize: ConsoleRestore.permission("manage_security"),
  fields: [...POLICY_FIELDS, ...ORDER_FIELDS],
  secretFields: [],
  recreate: true,
  current: async (tenantId, resourceKey) =>
    resourceKey === POLICY_ORDER_KEY ? lockedOrder(tenantId) : lockedPolicy(tenantId, policyIdOf(resourceKey)),
  apply: restorePolicy,
  publish: publishPolicies,
}

const policyBlockSettings: ConsoleRestore.Target = {
  resource: "policy_block_settings",
  authorize: ConsoleRestore.permission("manage_security"),
  fields: BLOCK_FIELDS,
  secretFields: [],
  recreate: false,
  current: async (tenantId) => {
    await ConsoleRestore.lockRows(policyBlockSettingsTable, eq(policyBlockSettingsTable.tenantId, tenantId))
    return loadPolicyBlockSettings(tenantId)
  },
  apply: async ({ actor, values }) => {
    const update = ConsoleRestore.parse(PolicyBlock.Update, values)
    const admin = await resolveAdminActor(actor)
    const saved = await savePolicyBlockSettings(actor.tenantId, update, admin.userUuid)
    return { before: saved.before, after: saved.after }
  },
  publish: publishPolicies,
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? { ...value } : {}
}

function withoutNulls(value: unknown): Record<string, unknown> {
  return Object.fromEntries(Object.entries(asRecord(value)).filter(([, entry]) => entry !== null))
}

function canaryUpdate(values: ConsoleRestore.Values): Record<string, unknown> {
  const canary = {
    ...("canaryTokensEnabled" in values ? { enabled: values.canaryTokensEnabled } : {}),
    ...("canaryTokensAction" in values ? { action: values.canaryTokensAction } : {}),
  }
  return Object.keys(canary).length > 0 ? { canaryTokens: canary } : {}
}

const DIRECT_SECURITY_FIELDS = SECURITY_FIELDS.filter(
  (field) => !["canaryTokensEnabled", "canaryTokensAction", "termMasking", "shadowAiDiscovery"].includes(field),
)

export function securityUpdateOf(values: ConsoleRestore.Values): SecurityConfig.Update {
  const direct = ConsoleRestore.pickDefined(values, DIRECT_SECURITY_FIELDS)
  const masking = "termMasking" in values ? { termMasking: { enabled: asRecord(values.termMasking).enabled } } : {}
  const discovery =
    "shadowAiDiscovery" in values
      ? {
          shadowAiDiscovery: Object.fromEntries(
            Object.entries(withoutNulls(values.shadowAiDiscovery)).filter(([key]) => key !== "workEmailDomains"),
          ),
        }
      : {}
  return ConsoleRestore.parse(SecurityConfig.Update, { ...direct, ...canaryUpdate(values), ...masking, ...discovery })
}

async function authorizeSecurity(request: Request): Promise<AuthContext> {
  const auth = await requireRole(request, "manage_security")
  await requireLicenseFeature(auth.tenantId, "basicSecretScanning")
  return auth
}

async function securityShape(tenantId: string): Promise<Readonly<Record<string, unknown>> | null> {
  const module = await loadSecurityPolicies()
  return module.configAuditShape(tenantId, createSecurityPoliciesHost())
}

const securityConfig: ConsoleRestore.Target = {
  resource: "security_config",
  authorize: authorizeSecurity,
  fields: SECURITY_FIELDS,
  secretFields: SECURITY_SECRET_FIELDS,
  recreate: false,
  current: async (tenantId) => {
    await ConsoleRestore.lockRows(securityConfigTable, eq(securityConfigTable.tenantId, tenantId))
    return securityShape(tenantId)
  },
  apply: async ({ actor, values, current }) => {
    const update = securityUpdateOf(values)
    const module = await loadSecurityPolicies()
    const { features } = await getEffectiveLicenseContext(actor.tenantId)
    await module.updateConfig(
      { tenantId: actor.tenantId, licence: { features }, update, audit: async () => undefined },
      createSecurityPoliciesHost(),
    )
    const after = await securityShape(actor.tenantId)
    if (!after) throw ConsoleRestore.staleWrite()
    return { before: current, after }
  },
  publish: async (tenantId) => {
    await ConfigPublisher.publishConfigChanged(tenantId, "security")
  },
}

export const policyRestoreTargets: readonly ConsoleRestore.Target[] = [policies, policyBlockSettings, securityConfig]
