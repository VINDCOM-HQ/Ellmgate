import { redirect } from "@sveltejs/kit"
import { SessionStore } from "#lib/server/session-store.ts"
import { sessionForAuthMode } from "#lib/server/session-auth-mode.ts"
import { LoginReturn } from "#lib/login-return.ts"
import { LocalAdmin } from "#lib/server/local-admin.ts"
import type { PageServerLoad } from "./$types"
import { sessionCookieName } from "#lib/server/session-cookies.ts"

export const load: PageServerLoad = async ({ url, cookies }) => {
  const sessionId = cookies.get(sessionCookieName())
  if (!sessionId) throw redirect(303, "/login")
  const session = await sessionForAuthMode(await SessionStore.get(sessionId).catch(() => null))
  if (!session) throw redirect(303, "/login")
  if (session.passwordChangeRequired !== true) throw redirect(303, "/")
  const notice = await LocalAdmin.passwordResetNotice({ tenantId: session.tenantId, userId: session.userId })
  return {
    email: session.email,
    returnUrl: LoginReturn.safePath(url.searchParams.get("returnUrl"), url.origin),
    resetNotice: notice ? { resetAt: notice.resetAt.toISOString(), resetBy: notice.resetBy } : null,
  }
}
