import { and, eq } from "drizzle-orm"
import { ReservedGroups } from "@vindcom/platform-core/security/reserved-groups"
import { db } from "#db"
import { userTable } from "#schema"
import { ApiError } from "#lib/server/api-utils.ts"
import { isUuidString } from "#lib/server/idp-directory.ts"
import { ensureUser } from "#lib/server/auto-provision.ts"
import { IdentityProviderStore } from "#lib/server/identity-provider-store.ts"
import { subjectMatcher } from "#lib/server/subject-matcher.ts"
import { configuredIdpSubjectSpace } from "#lib/server/subject-space.ts"
import { logger } from "./server-logger"
import { validationError } from "@vindcom/platform-core/http/api-error"
import { INTEGRATION_IDP_PREFIX, isReservedHumanIdentity } from "./service-principal"

const userDisabled = () => new ApiError(403, "This user account is disabled", "user_disabled")

export const LOOKUP_BY_PRIMARY_KEY = "primary_key" as const
export const LOOKUP_BY_IDP_SUBJECT = "idp_subject" as const

export type PrincipalLookup = typeof LOOKUP_BY_PRIMARY_KEY | typeof LOOKUP_BY_IDP_SUBJECT

export interface PrincipalResolveInput {
  issuer: string
  tenantId: string
  subject: string
  email?: string
  displayName?: string
  groups: readonly string[]
  allowJitProvisioning: boolean
}

export interface LocalIssuerConfig {
  localIssuer: string
}

export interface ResolvedPrincipal {
  tenantId: string
  userId: string
  enabled: boolean
  lookup: PrincipalLookup
  provisioned: boolean
}

function normaliseIssuer(issuer: string): string {
  return issuer.trim().replace(/\/+$/, "")
}

export function isLocalIssuer(issuer: string, config: LocalIssuerConfig): boolean {
  const presented = normaliseIssuer(issuer)
  const local = normaliseIssuer(config.localIssuer)
  return local.length > 0 && presented === local
}

async function selectByPrimaryKey(tenantId: string, userId: string) {
  const [user] = await db()
    .select({ id: userTable.id, enabled: userTable.enabled, idpUserId: userTable.idpUserId })
    .from(userTable)
    .where(and(eq(userTable.tenantId, tenantId), eq(userTable.id, userId)))
    .limit(1)
  return user
}

async function selectByIdpSubject(tenantId: string, subject: string) {
  const matcher = subjectMatcher(subject, configuredIdpSubjectSpace(IdentityProviderStore.ssoEnv))
  if (matcher === null) return undefined
  const [user] = await db()
    .select({ id: userTable.id, enabled: userTable.enabled })
    .from(userTable)
    .where(and(eq(userTable.tenantId, tenantId), matcher))
    .limit(1)
  return user
}

function fallbackDisplayName(input: PrincipalResolveInput): string {
  const named = input.displayName?.trim()
  if (named) return named
  const local = input.email?.split("@")[0]?.trim()
  return local || "User"
}

function fallbackEmail(input: PrincipalResolveInput): string {
  const email = input.email?.trim()
  if (email) return email
  return `${input.subject}@idp.invalid`
}

export async function resolvePrincipalForGateway(
  input: PrincipalResolveInput,
  config: LocalIssuerConfig,
): Promise<ResolvedPrincipal> {
  const subject = input.subject.trim()
  if (!subject) {
    throw validationError("subject", "Must not be empty")
  }
  if (!input.issuer.trim()) {
    throw validationError("issuer", "Must not be empty")
  }

  if (isLocalIssuer(input.issuer, config)) {
    if (!isUuidString(subject)) {
      throw validationError("subject", "A locally issued subject must be a user identifier")
    }
    const user = await selectByPrimaryKey(input.tenantId, subject)
    if (!user || user.idpUserId?.startsWith(INTEGRATION_IDP_PREFIX)) {
      throw new ApiError(404, "user not found")
    }
    if (!user.enabled) {
      throw userDisabled()
    }
    return {
      tenantId: input.tenantId,
      userId: user.id,
      enabled: true,
      lookup: LOOKUP_BY_PRIMARY_KEY,
      provisioned: false,
    }
  }

  if (isReservedHumanIdentity(subject)) throw new ApiError(404, "user not found")
  const existing = await selectByIdpSubject(input.tenantId, subject)
  if (existing) {
    if (!existing.enabled) {
      throw userDisabled()
    }
    return {
      tenantId: input.tenantId,
      userId: existing.id,
      enabled: true,
      lookup: LOOKUP_BY_IDP_SUBJECT,
      provisioned: false,
    }
  }

  if (!input.allowJitProvisioning) {
    throw new ApiError(404, "user not found")
  }

  try {
    await ensureUser({
      tenantId: input.tenantId,
      userId: subject,
      email: fallbackEmail(input),
      displayName: fallbackDisplayName(input),
      idpGroupIds: ReservedGroups.withoutReserved(input.groups),
    })
  } catch (e) {
    logger.error("gateway principal just-in-time provisioning failed", { error: e })
    throw new ApiError(409, "user could not be provisioned", "principal_provisioning_conflict")
  }

  const provisioned = await selectByIdpSubject(input.tenantId, subject)
  if (!provisioned) {
    throw new ApiError(409, "user could not be provisioned", "principal_provisioning_conflict")
  }
  if (!provisioned.enabled) {
    throw userDisabled()
  }

  return {
    tenantId: input.tenantId,
    userId: provisioned.id,
    enabled: true,
    lookup: LOOKUP_BY_IDP_SUBJECT,
    provisioned: true,
  }
}
