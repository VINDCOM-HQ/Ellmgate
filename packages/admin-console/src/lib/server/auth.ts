import { nowMs } from "@vindcom/admin-console-core/clock"
import { eq } from "drizzle-orm"
import { ConsoleCookieNames } from "#lib/console-cookie-names.ts"
import { fail } from "@sveltejs/kit"
import { db } from "#db"
import { roleTable, auditTrailTable } from "#schema"
import { ApiError } from "./api-utils"
import { SessionStore, type SessionData } from "./session-store"
import { sessionForAuthMode } from "./session-auth-mode"
import { loadEnterpriseOidcLogin } from "./enterprise-loader"
import { isEnterpriseEditionRequired } from "./enterprise/errors"
import { ssoEnvConfigured, resolveAuthMode, assertLocalAuthAllowed } from "./auth-mode"
import { LocalTokens } from "./local-issuer-tokens"
import { ExchangedBearer } from "./exchanged-bearer"
import { getEffectiveLicense } from "./license-enforcement"
import { CommunityClient } from "@vindcom/platform-core/auth/community-clients"
import { IdentityProviderStore } from "./identity-provider-store"
import { CONSOLE_SUBJECT_SPACE, idpSubjectSpace, type SubjectSpace } from "./subject-space"
import { TenantCache } from "./tenant-cache"
import { timingSafeEqual } from "node:crypto"
import { bearerFingerprint, sessionFingerprint } from "./session-fingerprint"
import { logger } from "./server-logger"
import { matchRolesForTenantSubject } from "./subject-role-resolution"
import { resolveCallerPrincipal } from "./principal-subject"
import { roleSubjectOf } from "./role-subject"
import { ensureTenant, ensureUser } from "./auto-provision"
import * as AuditTrail from "./audit"
import { AuditAttribution } from "./audit-attribution"
import { recordUnauthenticatedFailure } from "./audit-auth-failure-sampling"
import { SYSTEM_AUDIT_ACTOR_ID } from "./audit-constants"
import { ReservedGroups } from "@vindcom/platform-core/security/reserved-groups"
import { assertCallerNotSuspended } from "./account-suspension"
import { CredentialCheck } from "./credential-epoch"
import { CredentialStateStore } from "./credential-state-store"
import { tokenTimes } from "./jwt-decode"
import { DefinitiveAuthRefusal } from "./definitive-auth-refusal"
import { claimsDelegation } from "./delegated-bearer"
import { routedPathOf } from "./request-path"
import { presentedBearer, presentedDpopToken } from "./bearer"
import { PasswordChangeGate } from "./password-change-gate"
import { env, isSecureCookies } from "#runtime-env"
import { BrowserSessionPaths } from "#lib/browser-session-paths.ts"
import type { BotHostDelegationContext } from "@vindcom/platform-core/enterprise-contracts/bot-host"
import { signAuditRow } from "#lib/server/audit-signing.ts"
import { ConsoleAccess } from "./console-access"
import { PermissionGate } from "./permission-gate"
import { INTEGRATION_IDP_PREFIX, isReservedHumanIdentity } from "./service-principal"

const AUDIT_ACTOR_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function isValidUuid(value: string | undefined): value is string {
  return typeof value === "string" && AUDIT_ACTOR_UUID_RE.test(value)
}

export { SYSTEM_AUDIT_ACTOR_ID }

export { DefinitiveAuthRefusal }
export { roleSubjectOf }

export interface AuthContext {
  tenantId: string
  userId: string
  roleSubjectId?: string
  subjectSpace?: SubjectSpace
  email: string
  roles: string[]
  clientId?: string
  session: SessionData | null
  bearerAuthTime?: number
  bearerIssuedAt?: number
  credentialVersion?: number
  delegation?: BotHostDelegationContext
  passwordChangeRequired?: boolean
}

export type RequireAuthOptions = {
  readonly allowDelegated?: boolean
}

export const DELEGATED_ROUTES: ReadonlySet<string> = new Set(["/api/v1/device/bot-host/turn-config"])

function delegatedAllowed(request: Request, options: RequireAuthOptions): boolean {
  if (options.allowDelegated !== true) return false
  const pathname = routedPathOf(request)
  return pathname !== null && DELEGATED_ROUTES.has(pathname)
}

function consoleIssuer(): string | null {
  try {
    return env().ADMIN_CONSOLE_URL
  } catch {
    return null
  }
}

async function delegatedBotConsole() {
  try {
    const { loadBotHostConsole } = await import("./enterprise/loaders/bot-host")
    return await loadBotHostConsole()
  } catch (error) {
    if (isEnterpriseEditionRequired(error)) throw new ApiError(401, "Authentication failed")
    throw error
  }
}

async function authenticateDelegatedBearer(request: Request, token: string): Promise<AuthContext> {
  const botConsole = await delegatedBotConsole()
  const principal = await botConsole.authenticateDelegated(request, token)
  return { ...principal, roles: ReservedGroups.withoutReserved(principal.roles), subjectSpace: "idp", session: null }
}

export { decodeJwtPayload } from "./jwt-decode"

export const ACCOUNT_DISABLED_CODE = "account_disabled"
const ACCOUNT_DISABLED_MESSAGE = "Your account has been disabled by your organisation."

async function assertBearerCredentialsCurrent(context: AuthContext): Promise<void> {
  const state = await CredentialStateStore.read(context.tenantId, context.userId, context.subjectSpace)
  const verdict =
    resolveAuthMode() === "local"
      ? CredentialCheck.consoleCredential(state, context.credentialVersion, "local", context.bearerIssuedAt)
      : CredentialCheck.idpCredential(state, context.bearerIssuedAt)
  if (verdict === "disabled") throw new ApiError(403, ACCOUNT_DISABLED_MESSAGE, ACCOUNT_DISABLED_CODE)
  if (verdict !== "current") throw new ApiError(401, "Sign in again to continue", "reauthentication_required")
}

async function authenticateCommunityBearer(token: string, source?: string): Promise<AuthContext> {
  try {
    const claims = await LocalTokens.verifyAccessToken(token, env().ADMIN_CONSOLE_URL)
    if (!CommunityClient.isValid(claims.clientId)) {
      throw new DefinitiveAuthRefusal(401, "Authentication failed", undefined, {
        tenantId: claims.tid,
        subject: claims.sub,
        subjectSpace: CONSOLE_SUBJECT_SPACE,
      })
    }
    const license = await getEffectiveLicense(claims.tid)
    assertLocalAuthAllowed(license.tier)
    const principal = await resolveCallerPrincipal(claims.tid, claims.sub)
    const roleSubjectId = principal.subjectId
    if (roleSubjectId?.startsWith(INTEGRATION_IDP_PREFIX)) throw new ApiError(401, "Authentication failed")

    return {
      tenantId: claims.tid,
      userId: claims.sub,
      subjectSpace: CONSOLE_SUBJECT_SPACE,
      ...(roleSubjectId === null ? {} : { roleSubjectId }),
      email: claims.email ?? "",
      roles: ReservedGroups.forSubject({ isOwner: principal.isOwner, externalGroups: claims.groups }),
      clientId: claims.clientId,
      session: null,
      ...tokenTimes(token),
      credentialVersion: claims.cv,
    }
  } catch (error) {
    if (error instanceof ApiError) throw error
    const fingerprint = bearerFingerprint(token)
    const reason = error instanceof Error ? error.message : String(error)
    logger.error("community bearer token verification failed", {
      source: source ?? "unknown",
      fingerprint,
      reason,
    })
    throw new ApiError(401, "Authentication failed")
  }
}

async function authenticateBearerToken(token: string, source?: string): Promise<AuthContext> {
  if (resolveAuthMode() === "local") {
    return authenticateCommunityBearer(token, source)
  }
  if (!ssoEnvConfigured()) {
    throw new ApiError(401, "Authentication failed")
  }
  if (ExchangedBearer.isConsoleToken(token)) return ExchangedBearer.authenticate(token)
  try {
    const oidc = await loadEnterpriseOidcLogin()
    const claims = await oidc.verifyBearer({
      env: IdentityProviderStore.ssoEnv(),
      token,
      clockSkewToleranceSecs: 60,
      nowMs: nowMs(),
    })
    if (isReservedHumanIdentity(claims.userId)) throw new ApiError(401, "Authentication failed")

    if (claims.hasGroupOverage) {
      logger.warn("group overage detected — RBAC may fall back to default roles", {
        userId: claims.userId,
      })
    }

    const tenantId = await TenantCache.resolve(claims.tenantDirectoryId)
    if (!tenantId) {
      throw new ApiError(403, "No tenant found for this identity provider directory")
    }

    return {
      tenantId,
      userId: claims.userId,
      subjectSpace: idpSubjectSpace(IdentityProviderStore.ssoEnv().SSO_PROVIDER),
      email: claims.email,
      roles: ReservedGroups.withoutReserved(claims.groups),
      clientId: claims.clientId,
      session: null,
      ...tokenTimes(token),
    }
  } catch (error) {
    if (error instanceof ApiError) throw error
    const fingerprint = bearerFingerprint(token)
    const reason = error instanceof Error ? error.message : String(error)
    logger.error("bearer token verification failed", {
      source: source ?? "unknown",
      fingerprint,
      reason,
    })
    throw new ApiError(401, "Authentication failed")
  }
}

async function authenticateSession(request: Request, sessionId: string): Promise<AuthContext> {
  const session = await sessionForAuthMode(await SessionStore.get(sessionId))
  if (!session) {
    throw new ApiError(401, "Session expired or invalid")
  }
  const consoleAccess = await ConsoleAccess.allowedFor(request, {
    tenantId: session.tenantId,
    userId: session.userId,
    roles: session.groups,
  })
  if (!consoleAccess) {
    await SessionStore.destroy(session.id)
    throw new ApiError(403, ConsoleAccess.REFUSAL_MESSAGE, ConsoleAccess.REFUSAL_CODE)
  }

  if (session.refreshToken && SessionStore.needsTokenRefresh(session)) {
    try {
      await refreshIdpToken(session)
    } catch (err) {
      logger.warn("proactive token refresh failed", {
        sessionFingerprint: sessionFingerprint(session.id),
        reason: err,
      })
    }
  }

  await SessionStore.touch(session.id)

  let effectiveTenantId = session.tenantId
  try {
    const lookupKey = session.directoryId || session.tenantId
    const resolvedTenantId = await ensureTenant(
      lookupKey,
      session.idpType || "entra",
      session.groups ?? [],
      session.userId ?? null,
    )
    if (resolvedTenantId && resolvedTenantId !== session.tenantId) {
      effectiveTenantId = resolvedTenantId
      await SessionStore.updateTenantId(session.id, resolvedTenantId)
      logger.info("session tenant remapped", {
        sessionFingerprint: sessionFingerprint(session.id),
        fromTenantId: session.tenantId,
        toTenantId: resolvedTenantId,
      })
    }
  } catch (err) {
    logger.warn("session tenant reconciliation failed", {
      sessionFingerprint: sessionFingerprint(session.id),
      tenantId: session.tenantId,
      reason: err,
    })
  }

  try {
    await ensureUser({
      tenantId: effectiveTenantId,
      userId: session.userId,
      email: session.email,
      displayName: session.displayName,
      idpGroupIds: session.groups,
    })
  } catch (err) {
    logger.warn("session user provisioning failed", {
      sessionFingerprint: sessionFingerprint(session.id),
      reason: err,
    })
  }

  return {
    tenantId: effectiveTenantId,
    userId: session.userId,
    subjectSpace: idpSubjectSpace(session.idpType),
    email: session.email,
    roles: session.groups,
    session,
    credentialVersion: session.credentialVersion ?? 0,
    ...(session.passwordChangeRequired ? { passwordChangeRequired: true } : {}),
  }
}

async function refreshIdpToken(session: SessionData): Promise<void> {
  if (!session.refreshToken || !ssoEnvConfigured()) return

  const oidc = await loadEnterpriseOidcLogin()
  const result = await oidc.refreshTokens({
    env: IdentityProviderStore.ssoEnv(),
    refreshToken: session.refreshToken,
    idToken: session.idpToken,
    nowMs: nowMs(),
  })
  if (result.rejected) {
    throw new Error("IdP token refresh rejected")
  }

  await SessionStore.updateTokens(session.id, result.idpToken, result.idpTokenExp, result.refreshToken)
}

const auditedDenials = new WeakSet<ApiError>()

async function recordAccessDenial(
  request: Request,
  error: unknown,
  context?: { auth: AuthContext; requiredPermission: string },
): Promise<void> {
  if (!(error instanceof ApiError)) return
  if (error.status !== 401 && error.status !== 403) return
  if (auditedDenials.has(error)) return
  auditedDenials.add(error)

  try {
    await AuditTrail.auditLogAccessDenial({
      request,
      status: error.status,
      auth: context
        ? {
            tenantId: context.auth.tenantId,
            userId: context.auth.userId,
            subjectSpace: context.auth.subjectSpace,
            email: context.auth.email,
          }
        : undefined,
      requiredPermission: context?.requiredPermission,
    })
  } catch (auditError) {
    logger.error("access denial audit failed", {
      method: request.method,
      status: error.status,
      reason: auditError,
    })
  }
}

export type RequiredPermission = string | readonly string[]

export function permissionList(required: RequiredPermission): readonly string[] {
  return typeof required === "string" ? [required] : required
}

export function satisfiesPermission(flags: Readonly<Record<string, unknown>>, required: RequiredPermission): boolean {
  return (
    PermissionGate.verdict(PermissionGate.mergedFlags([{ permissions: flags }]), permissionList(required)) === "allowed"
  )
}

export async function requireRole(request: Request, requiredPermission: RequiredPermission): Promise<AuthContext> {
  const auth = await requireAuth(request)
  if (auth.delegation) throw new ApiError(401, "Authentication failed")

  const roles = await db()
    .select({
      id: roleTable.id,
      idpGroupIds: roleTable.idpGroupIds,
      entraGroupIds: roleTable.entraGroupIds,
      applicability: roleTable.applicability,
      permissions: roleTable.permissions,
    })
    .from(roleTable)
    .where(eq(roleTable.tenantId, auth.tenantId))

  const matchedRoles = await matchRolesForTenantSubject({
    tenantId: auth.tenantId,
    subjectId: roleSubjectOf(auth),
    groups: auth.roles,
    roles,
  })

  const required = permissionList(requiredPermission)
  const verdict = PermissionGate.verdict(PermissionGate.mergedFlags(matchedRoles), required)

  if (verdict !== "allowed") {
    const denial = PermissionGate.refusal(verdict, required)
    await recordAccessDenial(request, denial, { auth, requiredPermission: required.join(" | ") })
    throw denial
  }

  return auth
}

export async function requireRoleForAction(
  request: Request,
  requiredPermission: RequiredPermission,
): Promise<{ auth: AuthContext } | { failure: ReturnType<typeof fail<{ error: string }>> }> {
  try {
    return { auth: await requireRole(request, requiredPermission) }
  } catch (e) {
    if (e instanceof ApiError) return { failure: fail(e.status, { error: e.message }) }
    throw e
  }
}

export const APP_SIGN_IN_EVENT = "local.app_sign_in"
export const APP_SIGN_IN_SUCCESS = "success"

export const TOKEN_GRANT_EVENT = "oidc.token_grant"

export type TokenGrantType = "authorization_code" | "refresh_token" | "token_exchange"

export type AuthEvent =
  | "login"
  | "logout"
  | "refresh"
  | "auth_failure"
  | typeof APP_SIGN_IN_EVENT
  | typeof TOKEN_GRANT_EVENT

export interface AuthEventDetails {
  readonly tenantId?: string
  readonly userId?: string
  readonly email?: string
  readonly reason?: string
  readonly ip?: string
  readonly usernameHash?: string
  readonly path?: string
  readonly subjectSpace?: SubjectSpace
  readonly clientId?: string
  readonly grantType?: TokenGrantType
}

export const ALWAYS_RECORDED_AUTH_FAILURES: ReadonlySet<string> = new Set(["account_locked"])

const DEFAULT_AUTH_FAILURE_PATH = BrowserSessionPaths.COLLECTION

function samplesAuthFailure(event: AuthEvent, details: AuthEventDetails): boolean {
  const failure = event === "auth_failure" || (event === APP_SIGN_IN_EVENT && details.reason !== APP_SIGN_IN_SUCCESS)
  if (!failure || details.userId) return false
  return !ALWAYS_RECORDED_AUTH_FAILURES.has(details.reason ?? "")
}

async function sampledAuthFailureRecorded(tenantId: string, details: AuthEventDetails): Promise<boolean> {
  try {
    const decision = await recordUnauthenticatedFailure({
      tenantId,
      ip: details.ip ?? "unknown",
      pathname: details.path ?? DEFAULT_AUTH_FAILURE_PATH,
    })
    return decision.record
  } catch (error) {
    logger.warn("auth failure sampling unavailable; recording the event", {
      reason: error instanceof Error ? error.name : "unknown",
    })
    return true
  }
}

function authEventDetails(details: AuthEventDetails, at: Date): Record<string, unknown> {
  return {
    reason: details.reason,
    at: at.toISOString(),
    ...(details.usernameHash ? { usernameHash: details.usernameHash } : {}),
    ...(details.path ? { path: details.path } : {}),
    ...(details.userId && !isValidUuid(details.userId) ? { subject: details.userId } : {}),
    ...(details.clientId ? { clientId: details.clientId } : {}),
    ...(details.grantType ? { grantType: details.grantType } : {}),
  }
}

export async function auditAuthEvent(event: AuthEvent, details: AuthEventDetails): Promise<void> {
  try {
    const tenantId = details.tenantId ?? (await AuditTrail.resolveDeploymentTenantId())
    if (!tenantId) {
      logger.warn("auth event not audited: no deployment tenant yet", { event, reason: details.reason })
      return
    }
    if (samplesAuthFailure(event, details) && !(await sampledAuthFailureRecorded(tenantId, details))) return
    const actor = await AuditAttribution.of(tenantId, details.userId, details.subjectSpace)
    await db()
      .insert(auditTrailTable)
      .values(
        await signAuditRow({
          tenantId,
          actorId: actor.actorId,
          actorEmail: details.email || undefined,
          action: event,
          resource: "auth",
          details: authEventDetails(details, new Date()),
          ipAddress: details.ip ?? "unknown",
        }),
      )
  } catch (error) {
    logger.error("auth event audit logging failed", {
      event,
      reason: details.reason,
      errorName: error instanceof Error ? error.name : "unknown",
    })
  }
}

export async function requireAuth(request: Request, options: RequireAuthOptions = {}): Promise<AuthContext> {
  try {
    const context = await resolveAuthenticatedContext(request, options)
    if (context.delegation && !delegatedAllowed(request, options)) throw new ApiError(401, "Authentication failed")
    if (context.passwordChangeRequired && !PasswordChangeGate.allowsApi(routedPathOf(request))) {
      throw PasswordChangeGate.refusal()
    }
    return context
  } catch (error) {
    await recordAccessDenial(request, error)
    throw error
  }
}

async function resolveAuthenticatedContext(request: Request, options: RequireAuthOptions): Promise<AuthContext> {
  const url = new URL(request.url)

  const sender = presentedDpopToken(request)
  if (sender !== null) {
    if (!claimsDelegation(sender, consoleIssuer) || !delegatedAllowed(request, options)) {
      logger.warn("sender-constrained token refused on a route that does not accept it", {
        method: request.method,
        path: url.pathname,
      })
      throw new ApiError(401, "Authentication failed", "invalid_token")
    }
    return authenticateDelegatedBearer(request, sender)
  }
  const bearer = presentedBearer(request)
  if (bearer && claimsDelegation(bearer, consoleIssuer)) {
    logger.warn("sender-constrained token refused under the Bearer scheme", {
      method: request.method,
      path: url.pathname,
    })
    throw new ApiError(401, "Authentication failed", "invalid_token")
  }
  if (bearer) {
    const context = await authenticateBearerToken(bearer, `Bearer ${request.method} ${url.pathname}`)
    await assertCallerNotSuspended(context.tenantId, context.userId, context.subjectSpace).catch((error: unknown) => {
      if (!(error instanceof ApiError)) throw error
      throw new DefinitiveAuthRefusal(error.status, error.message, error.code, {
        tenantId: context.tenantId,
        subject: context.userId,
        subjectSpace: context.subjectSpace,
      })
    })
    await assertBearerCredentialsCurrent(context)
    return context
  }

  const cookieStr = request.headers.get("Cookie") ?? ""
  const sessionId = ConsoleCookieNames.valueFrom(cookieStr, ConsoleCookieNames.session(isSecureCookies()))
  if (sessionId) {
    return authenticateSession(request, sessionId)
  }

  const cookieNames = cookieStr
    ? cookieStr
        .split(";")
        .map((c) => c.trim().split("=")[0])
        .join(", ")
    : "(none)"
  logger.debug("no auth token found", {
    method: request.method,
    path: url.pathname,
    cookiesPresent: cookieNames,
  })
  throw new ApiError(401, "Missing or invalid authentication")
}

export function constantTimeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8")
  const bufB = Buffer.from(b, "utf8")
  if (bufA.length !== bufB.length) return false
  return timingSafeEqual(bufA, bufB)
}

export function validateCsrf(request: Request, session: SessionData): void {
  const method = request.method.toUpperCase()
  if (method === "GET" || method === "HEAD" || method === "OPTIONS") return

  const csrfHeader = request.headers.get("x-csrf-token")
  if (!csrfHeader || !constantTimeEqual(csrfHeader, session.csrfToken)) {
    throw new ApiError(403, "CSRF validation failed")
  }
}
