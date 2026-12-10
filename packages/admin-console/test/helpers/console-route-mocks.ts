import { mock } from "bun:test"
import type { ConsoleChangeHistory } from "@vindcom/platform-core/enterprise-contracts/console-change-history"
import { ApiError } from "@vindcom/platform-core/http/api-error"
import * as actualDb from "#db"
import * as actualAuth from "#lib/server/auth.ts"
import * as actualAudit from "#lib/server/audit.ts"
import * as actualDepartmentAuth from "#lib/server/department-auth.ts"
import * as actualAdminActor from "#lib/server/enrollment/admin-actor.ts"
import * as actualRateLimits from "#lib/server/enrollment/rate-limits.ts"
import * as actualIdentityProviderLicence from "#lib/server/identity-provider-licence.ts"
import * as actualLicenseFeatures from "#lib/server/license-features.ts"
import * as actualObservabilityLicense from "#lib/server/observability-license.ts"
import { createAccessSimulator, createFakeDb, type AccessSimulator } from "#lib/server/route-access.test-fixture.ts"


const EMPTY_CONSOLE_CHANGE_HISTORY: ConsoleChangeHistory.Module = {
  digest: async () => "0".repeat(64),
  record: async () => undefined,
  history: async () => ({ versions: [], headId: null }),
  version: async () => null,
  headId: async () => null,
  planRestore: async () => {
    throw new ApiError(404, "Change not found", "not_found")
  },
  valuesFor: async () => new Map(),
}
export type FakeTables = Record<string, Record<string, unknown>[]>

export interface ConsoleRouteMocks {
  readonly access: AccessSimulator
  readonly fake: ReturnType<typeof createFakeDb>
}

const ALL_FEATURES = new Proxy({}, { get: () => true, has: () => true }) as Record<string, boolean>

const LICENSED_CONTEXT = {
  licensed: true,
  tier: "enterprise",
  features: ALL_FEATURES,
  featureAccess: new Proxy({}, { get: () => ({ status: "available" }) }),
} as unknown as actualLicenseFeatures.EffectiveLicenseContext

export function installConsoleRouteMocks(tables: FakeTables = {}): ConsoleRouteMocks {
  const access = createAccessSimulator()
  const fake = createFakeDb(tables)

  mock.module("#db", () => ({
    ...actualDb,
    db: fake.db,
    withTenantDbTransaction: async <T>(_tenantId: string, run: (tx: unknown) => Promise<T>) =>
      fake.db().transaction(run as never),
  }))
  mock.module("#lib/server/auth.ts", () => ({
    ...actualAuth,
    requireAuth: access.requireAuth,
    requireRole: access.requireRole,
  }))
  mock.module("#lib/server/department-auth.ts", () => ({
    ...actualDepartmentAuth,
    requirePermission: access.requirePermission,
    requireAnyPermission: access.requireAnyPermission,
    getMergedPermissionFlags: access.getMergedPermissionFlags,
    resolveAllowedDepartmentIds: access.resolveAllowedDepartmentIds,
  }))
  mock.module("#lib/server/audit.ts", () => ({ ...actualAudit, auditLog: async () => undefined }))
  mock.module("#lib/server/enterprise/loaders/console-change-history.ts", () => ({
    loadConsoleChangeHistory: async () => EMPTY_CONSOLE_CHANGE_HISTORY,
    loadOptionalConsoleChangeHistory: async () => null,
  }))
  mock.module("#lib/server/license-features.ts", () => ({
    ...actualLicenseFeatures,
    getEffectiveLicenseContext: async () => LICENSED_CONTEXT,
    hasLicenseFeature: () => true,
    requireLicenseFeature: async () => LICENSED_CONTEXT,
    requireEnterpriseFeature: async () => LICENSED_CONTEXT,
  }))
  mock.module("#lib/server/identity-provider-licence.ts", () => ({
    ...actualIdentityProviderLicence,
    requireIdentityProviderLicence: async () => undefined,
    readIdentityProviderLicence: async () => true,
    deploymentLicensesIdentityProvider: async () => true,
  }))
  mock.module("#lib/server/observability-license.ts", () => ({
    ...actualObservabilityLicense,
    isAuditTrailLicensed: async () => true,
    requireAuditTrailLicense: async () => undefined,
  }))

  mock.module("#lib/server/enrollment/rate-limits.ts", () => ({
    ...actualRateLimits,
    allowEnrollmentRequest: async () => true,
  }))
  mock.module("#lib/server/enrollment/admin-actor.ts", () => ({
    ...actualAdminActor,
    resolveAdminActor: async (auth: { userId: string; email: string }) => ({
      userUuid: auth.userId,
      auditId: auth.userId,
      email: auth.email,
      authSource: "local",
      isOwner: true,
    }),
  }))

  return { access, fake }
}
