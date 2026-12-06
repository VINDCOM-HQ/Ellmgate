import type { Cookies } from "@sveltejs/kit"
import { and, eq } from "drizzle-orm"
import { db } from "#db"
import { userTable } from "#schema"
import { IssuerPaths } from "#lib/issuer-paths.ts"
import { auditAuthEvent } from "./auth"
import { ConsoleAccess } from "./console-access"
import { presentedBearer } from "./bearer"
import { SessionStore, type SessionData } from "./session-store"
import { sessionForAuthMode } from "./session-auth-mode"
import { sessionCookieName, clearAuthCookies } from "./session-cookies"
import { CONSOLE_SUBJECT_SPACE } from "#lib/server/subject-space.ts"

export namespace ConsoleSessionGate {
  export type Verdict = "pass" | "refuse_api" | "refuse_page" | "signed_out"

  const STATUS_PATHS: ReadonlySet<string> = new Set(["/health", "/ready"])

  export function applies(pathname: string): boolean {
    if (STATUS_PATHS.has(pathname)) return false
    if (pathname === ConsoleAccess.REFUSAL_PAGE) return false
    if (pathname.startsWith("/internal/")) return false
    return !IssuerPaths.isIssuerPath(pathname)
  }

  async function auditedUserId(session: SessionData): Promise<string | undefined> {
    try {
      const [row] = await db()
        .select({ id: userTable.id })
        .from(userTable)
        .where(and(eq(userTable.tenantId, session.tenantId), eq(userTable.idpUserId, session.userId)))
        .limit(1)
      return row?.id
    } catch {
      return undefined
    }
  }

  async function endSession(
    sessionId: string,
    session: SessionData,
    cookies: Cookies,
    pathname: string,
  ): Promise<void> {
    await SessionStore.destroy(sessionId)
    clearAuthCookies(cookies)
    await auditAuthEvent("auth_failure", {
      tenantId: session.tenantId,
      userId: await auditedUserId(session),
      subjectSpace: CONSOLE_SUBJECT_SPACE,
      reason: "console_access_revoked",
      path: pathname,
    })
  }

  export async function check(input: {
    readonly request: Request
    readonly cookies: Cookies
    readonly pathname: string
    readonly guardedPath: boolean
    readonly isDataRequest: boolean
  }): Promise<Verdict> {
    if (!applies(input.pathname) || presentedBearer(input.request) !== null) return "pass"
    const sessionId = input.cookies.get(sessionCookieName())
    if (!sessionId) return "pass"
    const session = await sessionForAuthMode(await SessionStore.get(sessionId))
    if (!session) return "pass"
    const allowed = await ConsoleAccess.allowedFor(input.request, {
      tenantId: session.tenantId,
      userId: session.userId,
      roles: session.groups,
    })
    if (allowed) return "pass"
    await endSession(sessionId, session, input.cookies, input.pathname)
    if (input.guardedPath) return "refuse_api"
    return input.isDataRequest ? "signed_out" : "refuse_page"
  }
}
