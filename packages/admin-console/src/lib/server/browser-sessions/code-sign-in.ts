import { nowMs } from "@vindcom/admin-console-core/clock"
import type { Cookies } from "@sveltejs/kit"
import { env } from "#runtime-env"
import { IdentityProviderStore } from "#lib/server/identity-provider-store.ts"
import { apiErrorResponse } from "#lib/server/api-utils.ts"
import { loadEnterpriseOidcLogin } from "#lib/server/enterprise-loader.ts"
import { applyProvisioningDepartmentRules, ensureTenant, ensureUser } from "#lib/server/auto-provision.ts"
import { establishBrowserSession } from "#lib/server/session-cookies.ts"
import { auditAuthEvent } from "#lib/server/auth.ts"
import { assertCallerNotSuspended } from "#lib/server/account-suspension.ts"
import { CredentialStateStore } from "#lib/server/credential-state-store.ts"
import { logger } from "#lib/server/server-logger.ts"
import { signedInResponse, type SignInBody } from "./sign-in-body"
import { requestClientAddress } from "#lib/server/client-address.ts"
import { ConsoleAccess } from "#lib/server/console-access.ts"
import { BrowserSessionPaths } from "#lib/browser-session-paths.ts"
import { consoleSignInRefusal } from "./console-access-refusal"
import { idpSubjectSpace } from "#lib/server/subject-space.ts"
import { ReservedGroups } from "@vindcom/platform-core/security/reserved-groups"

type OidcLogin = Awaited<ReturnType<typeof loadEnterpriseOidcLogin>>
type CodeExchange = Awaited<ReturnType<OidcLogin["completeOidcCodeExchange"]>>

function authenticationFailed(status: number): Response {
  return apiErrorResponse({ status, message: "Authentication failed" })
}

function exchangeFailureStatus(oidc: OidcLogin, error: unknown): number {
  const expected = error instanceof oidc.OidcLoginError
  const status = expected && error.status === 500 ? 500 : 401
  if (status === 500) logger.error("OIDC login orchestration failed", { error })
  else if (expected) logger.info("OIDC login rejected by identity provider", { error })
  else logger.warn("OIDC login failed unexpectedly", { error })
  return status
}

async function exchangeCode(oidc: OidcLogin, body: SignInBody.AuthorizationCode): Promise<CodeExchange | number> {
  try {
    return await oidc.completeOidcCodeExchange({
      env: IdentityProviderStore.ssoEnv(),
      code: body.code,
      codeVerifier: body.codeVerifier,
      nonce: body.nonce,
      redirectUri: `${env().ADMIN_CONSOLE_URL}/auth/callback`,
      nowMs: nowMs(),
    })
  } catch (error) {
    return exchangeFailureStatus(oidc, error)
  }
}

export async function signInWithCode(input: {
  readonly request: Request
  readonly cookies: Cookies
  readonly body: SignInBody.AuthorizationCode
}): Promise<Response> {
  const oidc = await loadEnterpriseOidcLogin()
  const result = await exchangeCode(oidc, input.body)
  if (typeof result === "number") return authenticationFailed(result)
  const { idpType, idpToken, idpTokenExp, refreshToken, normalized } = result
  const groups = ReservedGroups.withoutReserved(normalized.groups)
  const subjectSpace = idpSubjectSpace(idpType)

  const tenantId = await ensureTenant(normalized.tenantDirectoryId, idpType, groups, normalized.userId)
  const ruleInput = {
    tenantId,
    idpGroupIds: groups,
    interactiveSignIn: true,
    groupsClaimComplete: normalized.groupsClaimComplete === true,
  }
  const provisioned = await ensureUser({
    ...ruleInput,
    userId: normalized.userId,
    email: normalized.email,
    displayName: normalized.displayName ?? "",
    deferDepartmentRules: true,
  })
  await assertCallerNotSuspended(tenantId, normalized.userId, subjectSpace)
  const credentials = await CredentialStateStore.read(tenantId, normalized.userId, subjectSpace)
  if (credentials && !credentials.enabled) return authenticationFailed(403)

  const clientIp = requestClientAddress(input.request)
  const consoleAccess = await ConsoleAccess.allowed({ tenantId, userId: normalized.userId, roles: groups })
  if (!consoleAccess) {
    return consoleSignInRefusal({
      tenantId,
      userId: normalized.userId,
      subjectSpace,
      clientIp,
      path: BrowserSessionPaths.COLLECTION,
    })
  }
  if (provisioned) await applyProvisioningDepartmentRules(ruleInput, provisioned)
  await establishBrowserSession({
    cookies: input.cookies,
    tenantId,
    userId: normalized.userId,
    email: normalized.email,
    displayName: normalized.displayName,
    groups,
    directoryId: normalized.tenantDirectoryId,
    idpType,
    idpToken,
    idpTokenExp,
    refreshToken,
    clientIp,
    credentialVersion: credentials?.credentialVersion ?? 0,
  })
  await auditAuthEvent("login", {
    tenantId,
    userId: normalized.userId,
    subjectSpace,
    email: normalized.email,
    ip: clientIp,
  })
  return signedInResponse(false)
}
