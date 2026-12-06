import { eq } from "drizzle-orm"
import { UserKeyProtocol } from "@vindcom/platform-core/enrollment/user-key-protocol"
import type { EnrollmentUserKeyAdmin } from "@vindcom/platform-core/schemas/enrollment-user-key-admin"
import { db } from "#db"
import { tenantTable } from "#schema"

export type UserKeyPolicy = {
  readonly requireEnrolledDeviceMode: EnrollmentUserKeyAdmin.EnrolledDeviceMode
  readonly userKeyCapDefault: number
  readonly userKeyDormantDays: number
  readonly attestationMaxAgeHours: number
}

export const DEFAULT_USER_KEY_POLICY: UserKeyPolicy = {
  requireEnrolledDeviceMode: "off",
  userKeyCapDefault: UserKeyProtocol.USER_KEY_CAP_DEFAULT,
  userKeyDormantDays: UserKeyProtocol.USER_KEY_DORMANT_DAYS_DEFAULT,
  attestationMaxAgeHours: UserKeyProtocol.ATTESTATION_MAX_AGE_HOURS_DEFAULT,
}

const POLICY_CACHE_TTL_MS = 30_000
const policyCache = new Map<string, { readonly policy: UserKeyPolicy; readonly at: number }>()

export function invalidateUserKeyPolicy(tenantId: string): void {
  policyCache.delete(tenantId)
}

export async function loadUserKeyPolicy(tenantId: string, nowMs: number = Date.now()): Promise<UserKeyPolicy> {
  const cached = policyCache.get(tenantId)
  if (cached && nowMs - cached.at < POLICY_CACHE_TTL_MS) return cached.policy
  const policy = await readUserKeyPolicy(tenantId)
  policyCache.set(tenantId, { policy, at: nowMs })
  return policy
}

export async function readUserKeyPolicy(tenantId: string): Promise<UserKeyPolicy> {
  const [row] = await db()
    .select({
      requireEnrolledDeviceMode: tenantTable.requireEnrolledDeviceMode,
      userKeyCapDefault: tenantTable.userKeyCapDefault,
      userKeyDormantDays: tenantTable.userKeyDormantDays,
      attestationMaxAgeHours: tenantTable.attestationMaxAgeHours,
    })
    .from(tenantTable)
    .where(eq(tenantTable.id, tenantId))
    .limit(1)
  return row ?? DEFAULT_USER_KEY_POLICY
}
