import { nowMs } from "@vindcom/admin-console-core/clock"
import type { BotHostConsoleModule } from "@vindcom/platform-core/enterprise-contracts/bot-host"
import * as schema from "#schema"
import { env } from "#runtime-env"
import { isAgentCatalogModel } from "#lib/agent-catalog-model-utils.ts"
import { parseBody, parseInput } from "#lib/server/api-utils.ts"
import { paginate } from "#lib/server/paginate.ts"
import { SYSTEM_AUDIT_ACTOR_ID } from "#lib/server/audit-constants.ts"
import { requireAuth, requireRole, validateCsrf } from "#lib/server/auth.ts"
import { areaRequirement } from "#lib/access-permissions.ts"
import { isDirectoryMember } from "#lib/server/directory-identity.ts"
import { loadSigningMaterial } from "#lib/server/config-signing-keys.ts"
import { CredentialCheck } from "#lib/server/credential-epoch.ts"
import { resolveAdminActor } from "#lib/server/enrollment/admin-actor.ts"
import { canonicalConsoleUrl } from "#lib/server/enrollment/console-origin.ts"
import { issueDeviceCert } from "#lib/server/enrollment/device-cert.ts"
import { sealEnrollmentKey } from "#lib/server/enrollment/enrollment-key.ts"
import {
  codedErrorResponse,
  invalidRequestResponse,
  NO_STORE,
  rateLimitedResponse,
} from "#lib/server/enrollment/http.ts"
import { reserveNonce } from "#lib/server/enrollment/nonce-store.ts"
import { uniqueViolation } from "#lib/server/enrollment/pg-errors.ts"
import { withinProofWindow } from "#lib/server/enrollment/proof-window.ts"
import { allowEnrollmentRequest, trustedClientAddress } from "#lib/server/enrollment/rate-limits.ts"
import { readBoundedBytes } from "#lib/server/enrollment/request-body.ts"
import { recordBotRevocation } from "#lib/server/enrollment/revocation-events.ts"
import { loadUserKeySigner } from "#lib/server/enrollment/user-key-signing.ts"
import { IdentityProviderStore } from "#lib/server/identity-provider-store.ts"
import {
  getEffectiveLicenseContext,
  hasLicenseFeature,
  requireEnterpriseFeature,
} from "#lib/server/license-features.ts"
import { createLimiterSet, perHour, perMinute } from "#lib/server/limiter-set.ts"
import { getPublicJwks, signLocalJwt, verifyLocalSignature } from "#lib/server/local-issuer.ts"
import { deliverableSkills } from "#lib/server/managed-skill-delivery.ts"
import { loadAgentMemoryPolicy } from "#lib/server/memory-policy-store.ts"
import { resolveDefaultPersona } from "#lib/server/default-persona.ts"
import { getCommandClient } from "#lib/server/redis.ts"
import { logger } from "#lib/server/server-logger.ts"
import { resolveMatchedRoleIdsForSubject } from "#lib/server/subject-role-resolution.ts"
import type { BotConsoleHost, BotConsoleTx } from "@vindcom/bot-console"
import { botHostIngestOnce } from "../hosts/bot-host-ingest.ts"
import { createCachedEnterpriseLoader } from "./cached-loader.ts"
import { loadEnterpriseOidcLogin } from "./oidc-login.ts"
import { createdOnce } from "#lib/server/created-once.ts"

export type BotHostConsole = BotHostConsoleModule<BotConsoleTx>

const ENTRA_DIRECTORY_ID = /^[0-9a-f-]{36}$/

function ssoDirectoryId(): string | null {
  try {
    const sso = IdentityProviderStore.ssoEnv()
    if (sso.SSO_PROVIDER !== "entra") return null
    const value = sso.SSO_TENANT_ID?.trim().toLowerCase()
    return value && ENTRA_DIRECTORY_ID.test(value) ? value : null
  } catch {
    return null
  }
}

export function botHostConsoleHost(): BotConsoleHost {
  return {
    schema,
    systemAuditActorId: SYSTEM_AUDIT_ACTOR_ID,
    noStore: NO_STORE,
    logger,
    env: () => env(),
    requireAuth,
    requireRole,
    validateCsrf,
    parseBody,
    parseInput,
    paginate,
    createdOnce,
    requireEnterpriseFeature: async (tenantId, feature) => {
      await requireEnterpriseFeature(tenantId, feature)
    },
    licensed: async (tenantId, feature) => hasLicenseFeature(await getEffectiveLicenseContext(tenantId), feature),
    resolveAdminActor,
    canonicalConsoleUrl,
    allowEnrollmentRequest,
    trustedClientAddress,
    readBoundedBytes,
    ingestOnce: botHostIngestOnce,
    rateLimitedResponse,
    invalidRequestResponse,
    codedErrorResponse,
    loadSigningMaterial,
    issueDeviceCert: async (tenantId, request) => issueDeviceCert(await loadUserKeySigner(tenantId), request),
    sealEnrollmentKey,
    reserveNonce,
    withinProofWindow,
    uniqueViolation,
    credentialIssuedBeforeEpoch: CredentialCheck.issuedBeforeEpoch,
    ssoDirectoryId,
    verifyIdpTokenForAudiences: async (token, audiences) => {
      const oidc = await loadEnterpriseOidcLogin()
      return oidc.verifyForAudiences({ env: IdentityProviderStore.ssoEnv(), token, audiences, nowMs: nowMs() })
    },
    redis: getCommandClient,
    createLimiterSet,
    perMinute,
    perHour,
    publicJwks: getPublicJwks,
    signLocalJwt,
    verifyLocalSignature,
    loadAgentMemoryPolicy,
    resolveDefaultPersonaName: async (tenantId, app) => (await resolveDefaultPersona(tenantId, app))?.name ?? null,
    resolveMatchedRoleIdsForSubject,
    deliverableSkills,
    isAgentCatalogModel,
    isDirectoryMember,
    recordBotRevocation,
  }
}

const botHostLoader = createCachedEnterpriseLoader<BotHostConsole>("bot-console", async () => {
  const mod = await import("@vindcom/bot-console")
  return mod.createBotConsole(botHostConsoleHost())
})

export async function loadBotHostConsole(): Promise<BotHostConsole> {
  return botHostLoader.load()
}

export async function botHostAdminConsole(request: Request): Promise<BotHostConsole> {
  const auth = await requireRole(request, areaRequirement("ai", request.method))
  await requireEnterpriseFeature(auth.tenantId, "botHosts")
  return loadBotHostConsole()
}

export async function botHostAccountConsole(request: Request): Promise<BotHostConsole> {
  const auth = await requireAuth(request)
  await requireEnterpriseFeature(auth.tenantId, "botHosts")
  return loadBotHostConsole()
}
