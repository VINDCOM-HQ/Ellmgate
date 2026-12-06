import { nowMs } from "@vindcom/admin-console-core/clock"
import type { Cookies } from "@sveltejs/kit"
import { isSecureCookies, cookieSameSite } from "#runtime-env"
import { db } from "#db"
import { tenantTable } from "#schema"
import { eq } from "drizzle-orm"
import { Tenant } from "@vindcom/platform-core/schemas/tenant"
import { SessionStore } from "./session-store"
import { guestFromToken, recordInteractiveSignIn } from "./interactive-sign-in"
import { idpSubjectSpace } from "./subject-space"
import { ConsoleCookieNames } from "#lib/console-cookie-names.ts"
import { SessionTimeoutPolicy } from "#lib/session-timeout-policy.ts"

export interface EstablishSessionParams {
  cookies: Cookies
  tenantId: string
  userId: string
  email: string
  displayName?: string
  groups: string[]
  directoryId: string
  idpType: string
  idpToken: string | null
  idpTokenExp: number
  refreshToken: string | null
  clientIp: string
  credentialVersion: number
  passwordChangeRequired?: boolean
}

export function sessionCookieName(): string {
  return ConsoleCookieNames.session(isSecureCookies())
}

export function csrfCookieName(): string {
  return ConsoleCookieNames.csrf(isSecureCookies())
}

export function sessionCookieFrom(cookieHeader: string | null | undefined): string | null {
  return ConsoleCookieNames.valueFrom(cookieHeader, sessionCookieName())
}

function deleteCookie(cookies: Cookies, name: string, path: string): void {
  cookies.delete(name, { path, secure: isSecureCookies(), sameSite: cookieSameSite() })
}

export function clearAuthCookies(cookies: Cookies): void {
  for (const name of [sessionCookieName(), csrfCookieName()]) {
    deleteCookie(cookies, name, "/")
  }
}

export async function establishBrowserSession(params: EstablishSessionParams): Promise<void> {
  let idleTimeoutMs = Tenant.DEFAULT_CONSOLE_IDLE_TIMEOUT_MINUTES * 60 * 1000
  let absoluteTimeoutMs = SessionTimeoutPolicy.DEFAULT_CONSOLE_ABSOLUTE_HOURS * 60 * 60 * 1000
  try {
    const [tenant] = await db()
      .select({
        consoleIdleTimeoutMinutes: tenantTable.consoleIdleTimeoutMinutes,
        pciMode: tenantTable.pciMode,
        consoleAbsoluteTimeoutHours: tenantTable.consoleAbsoluteTimeoutHours,
      })
      .from(tenantTable)
      .where(eq(tenantTable.id, params.tenantId))
      .limit(1)
    if (tenant) {
      idleTimeoutMs = Tenant.effectiveConsoleIdleTimeoutMinutes(tenant) * 60 * 1000
      absoluteTimeoutMs = SessionTimeoutPolicy.consoleAbsoluteHours(tenant.consoleAbsoluteTimeoutHours) * 60 * 60 * 1000
    }
  } catch {}

  const priorSessionId = params.cookies.get(sessionCookieName())
  if (priorSessionId) {
    await SessionStore.destroy(priorSessionId)
  }

  await recordInteractiveSignIn({
    tenantId: params.tenantId,
    subject: params.userId,
    subjectSpace: idpSubjectSpace(params.idpType),
    groups: params.groups,
    guest: guestFromToken(params.idpToken),
    at: new Date(nowMs()),
    credentialVersion: params.credentialVersion,
  })

  const session = await SessionStore.create({
    tenantId: params.tenantId,
    userId: params.userId,
    email: params.email,
    displayName: params.displayName ?? params.email,
    groups: params.groups,
    directoryId: params.directoryId,
    idpType: params.idpType,
    idpToken: params.idpToken ?? "",
    idpTokenExp: params.idpTokenExp,
    refreshToken: params.refreshToken,
    idleTimeoutMs,
    absoluteTimeoutMs,
    clientIp: params.clientIp,
    credentialVersion: params.credentialVersion,
    ...(params.passwordChangeRequired ? { passwordChangeRequired: true } : {}),
  })

  const sessionMaxAge = Math.ceil(absoluteTimeoutMs / 1000)
  params.cookies.set(sessionCookieName(), session.id, {
    path: "/",
    httpOnly: true,
    secure: isSecureCookies(),
    sameSite: cookieSameSite(),
    maxAge: sessionMaxAge,
  })
  params.cookies.set(csrfCookieName(), session.csrfToken, {
    path: "/",
    httpOnly: false,
    secure: isSecureCookies(),
    sameSite: cookieSameSite(),
    maxAge: sessionMaxAge,
  })
}
