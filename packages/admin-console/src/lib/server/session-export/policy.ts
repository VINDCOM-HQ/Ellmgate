import { eq, sql } from "drizzle-orm"
import { withTenantDbTransaction } from "#db"
import { sessionExportPolicyTable, tenantTable } from "#schema"
import { SessionExport } from "@vindcom/platform-core/schemas/session-export"
import { ApiError } from "#lib/server/api-utils.ts"
import { EDITION_REFUSAL } from "#lib/server/enterprise/errors.ts"
import {
  getEffectiveLicenseContext,
  hasLicenseFeature,
  type EffectiveLicenseContext,
} from "#lib/server/license-features.ts"
import { validationError } from "@vindcom/platform-core/http/api-error"

type TenantExecutor = Parameters<Parameters<typeof withTenantDbTransaction>[1]>[0]
type PolicyRow = typeof sessionExportPolicyTable.$inferSelect

export type Edition = { readonly enterprise: boolean; readonly dataProtection: boolean }

export type StoredPolicy = {
  readonly policy: SessionExport.Policy
  readonly configured: boolean
  readonly updatedAt: string | null
}

const COMMUNITY_EDITION: Edition = { enterprise: false, dataProtection: false }
const DAY_MS = 24 * 60 * 60 * 1000
const NON_ARCHIVE_MAX_TTL_DAYS = SessionExport.LIMITS.communityMaxTtlDays

function stringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : []
}

export function rowToPolicy(row: PolicyRow): SessionExport.Policy {
  const candidate = {
    enabled: row.enabled,
    maxBundleBytes: row.maxBundleBytes,
    defaultTtlDays: row.defaultTtlDays,
    maxTtlDays: row.maxTtlDays,
    allowedPurposes: stringArray(row.allowedPurposes),
    audience: {
      users: row.audienceUsers,
      roles: row.audienceRoles,
      departments: row.audienceDepartments,
      includeSubDepartments: row.audienceIncludeSubDepartments,
    },
    supportRoleIds: stringArray(row.supportRoleIds),
    includeReasoning: row.includeReasoning,
    toolOutput: row.toolOutput,
    secretHandling: row.secretHandling,
    ownerCanDelete: row.ownerCanDelete,
    adminContentAccess: row.adminContentAccess,
    ownerCanDownload: row.ownerCanDownload,
  }
  const parsed = SessionExport.Policy.safeParse(candidate)
  return parsed.success ? parsed.data : SessionExport.DEFAULT_POLICY
}

function policyColumns(policy: SessionExport.Policy) {
  return {
    enabled: policy.enabled,
    maxBundleBytes: policy.maxBundleBytes,
    defaultTtlDays: policy.defaultTtlDays,
    maxTtlDays: policy.maxTtlDays,
    allowedPurposes: [...policy.allowedPurposes],
    audienceUsers: policy.audience.users,
    audienceRoles: policy.audience.roles,
    audienceDepartments: policy.audience.departments,
    audienceIncludeSubDepartments: policy.audience.includeSubDepartments,
    supportRoleIds: [...policy.supportRoleIds],
    includeReasoning: policy.includeReasoning,
    toolOutput: policy.toolOutput,
    secretHandling: policy.secretHandling,
    ownerCanDelete: policy.ownerCanDelete,
    adminContentAccess: policy.adminContentAccess,
    ownerCanDownload: SessionExport.chatDownloadAllowed(policy),
  }
}

export function applyEditionLimits(policy: SessionExport.Policy, edition: Edition): SessionExport.Policy {
  if (edition.enterprise) return policy
  const purposes = policy.allowedPurposes.filter((purpose) => purpose !== "archive")
  const maxTtlDays = Math.min(policy.maxTtlDays, NON_ARCHIVE_MAX_TTL_DAYS)
  return {
    ...policy,
    allowedPurposes: purposes.length > 0 ? purposes : ["colleague"],
    maxTtlDays,
    defaultTtlDays: Math.min(policy.defaultTtlDays, maxTtlDays),
  }
}

export function assertPolicyAllowedForEdition(policy: SessionExport.Policy, edition: Edition): void {
  if (edition.enterprise) return
  if (policy.allowedPurposes.includes("archive") || policy.maxTtlDays > NON_ARCHIVE_MAX_TTL_DAYS) {
    throw new ApiError(
      403,
      "The archive purpose and retention beyond 90 days require the Enterprise edition",
      "license_required",
      EDITION_REFUSAL,
    )
  }
}

export function editionFromLicense(ctx: EffectiveLicenseContext): Edition {
  const enterprise = ctx.licensed && ctx.tier === "enterprise"
  return { enterprise, dataProtection: enterprise && hasLicenseFeature(ctx, "dataProtection") }
}

export async function resolveEdition(tenantId: string): Promise<Edition> {
  try {
    return editionFromLicense(await getEffectiveLicenseContext(tenantId))
  } catch {
    return COMMUNITY_EDITION
  }
}

export async function loadAgentSessionExportsBlock(
  tenantId: string,
  license: EffectiveLicenseContext,
): Promise<SessionExport.EnginePolicy> {
  return SessionExport.enginePolicy((await loadEffectivePolicy(tenantId, editionFromLicense(license))).policy)
}

export function withStoredDownloadSetting(
  policy: SessionExport.Policy,
  stored: SessionExport.Policy,
): SessionExport.Policy {
  if (policy.ownerCanDownload !== undefined) return policy
  return { ...policy, ownerCanDownload: SessionExport.chatDownloadAllowed(stored) }
}

async function selectRow(tx: TenantExecutor, tenantId: string): Promise<PolicyRow | undefined> {
  const [row] = await tx
    .select()
    .from(sessionExportPolicyTable)
    .where(eq(sessionExportPolicyTable.tenantId, tenantId))
    .limit(1)
  return row
}

function toStored(row: PolicyRow | undefined): StoredPolicy {
  if (!row) return { policy: SessionExport.DEFAULT_POLICY, configured: false, updatedAt: null }
  return { policy: rowToPolicy(row), configured: true, updatedAt: row.updatedAt.toISOString() }
}

export async function loadStoredPolicy(tenantId: string): Promise<StoredPolicy> {
  return toStored(await withTenantDbTransaction(tenantId, (tx) => selectRow(tx, tenantId)))
}

export async function loadEffectivePolicy(
  tenantId: string,
  edition?: Edition,
): Promise<{ policy: SessionExport.Policy; edition: Edition }> {
  const [stored, resolvedEdition] = await Promise.all([
    loadStoredPolicy(tenantId),
    edition ? Promise.resolve(edition) : resolveEdition(tenantId),
  ])
  return { policy: applyEditionLimits(stored.policy, resolvedEdition), edition: resolvedEdition }
}

export async function saveSessionExportPolicy(
  tenantId: string,
  policy: SessionExport.Policy,
  updatedBy: string | null,
): Promise<{ before: SessionExport.Policy; after: StoredPolicy }> {
  return withTenantDbTransaction(tenantId, async (tx) => {
    const existing = await selectRow(tx, tenantId)
    const before = existing ? rowToPolicy(existing) : SessionExport.DEFAULT_POLICY
    const values = policyColumns(withStoredDownloadSetting(policy, before))
    await tx
      .insert(sessionExportPolicyTable)
      .values({ tenantId, ...values, updatedBy })
      .onConflictDoUpdate({
        target: sessionExportPolicyTable.tenantId,
        set: { ...values, updatedBy, updatedAt: new Date() },
      })
    await tx
      .update(tenantTable)
      .set({ updatedAt: sql`now()` })
      .where(eq(tenantTable.id, tenantId))
    const saved = await selectRow(tx, tenantId)
    if (!saved) throw new Error("Session export policy was not saved")
    return { before, after: toStored(saved) }
  })
}

export function maxTtlDaysFor(policy: SessionExport.Policy, purpose: SessionExport.Purpose): number {
  return purpose === "archive" ? policy.maxTtlDays : Math.min(policy.maxTtlDays, NON_ARCHIVE_MAX_TTL_DAYS)
}

export function resolveExpiry(
  policy: SessionExport.Policy,
  purpose: SessionExport.Purpose,
  ttlDays: number | undefined,
  now: Date,
): Date {
  const cap = maxTtlDaysFor(policy, purpose)
  const days = ttlDays ?? Math.min(policy.defaultTtlDays, cap)
  if (days > cap) throw validationError("ttlDays", `Expiry must be at most ${cap} days for this purpose`)
  return new Date(now.getTime() + days * DAY_MS)
}

export function assertExpiryWithinPolicy(
  policy: SessionExport.Policy,
  purpose: SessionExport.Purpose,
  createdAt: Date,
  expiresAt: Date,
  now: Date,
): void {
  if (Number.isNaN(expiresAt.getTime()) || expiresAt.getTime() <= now.getTime()) {
    throw validationError("expiresAt", "Expiry must be in the future")
  }
  const cap = createdAt.getTime() + maxTtlDaysFor(policy, purpose) * DAY_MS
  if (expiresAt.getTime() > cap) throw validationError("expiresAt", "Expiry exceeds the maximum allowed by policy")
}

export const PURPOSE_NOT_ALLOWED_CODE = "purpose_not_allowed"

export function assertPurposeAllowed(policy: SessionExport.Policy, purpose: SessionExport.Purpose): void {
  if (!policy.allowedPurposes.includes(purpose)) {
    throw new ApiError(403, "This purpose is not allowed by policy", PURPOSE_NOT_ALLOWED_CODE)
  }
}
