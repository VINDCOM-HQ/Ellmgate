import { redirect } from "@sveltejs/kit"
import { SessionStore } from "#lib/server/session-store.ts"
import { sessionAuthContext } from "#lib/server/session-auth-context.ts"
import { resolveUserId } from "#lib/server/chat-utils.ts"
import { getMergedPermissionFlags } from "#lib/server/department-auth.ts"
import { computeGettingStartedStatus } from "#lib/getting-started/compute-status.ts"
import type { PageServerLoad } from "./$types"
import { sessionCookieName } from "#lib/server/session-cookies.ts"

export const load: PageServerLoad = async ({ cookies }) => {
  const sessionId = cookies.get(sessionCookieName())
  if (!sessionId) {
    throw redirect(302, "/login")
  }

  const session = await SessionStore.get(sessionId)
  if (!session) {
    throw redirect(302, "/login")
  }

  const auth = sessionAuthContext(session)

  const permissionFlags = await getMergedPermissionFlags(auth)
  const dbUserId = await resolveUserId(auth)
  const gettingStarted = await computeGettingStartedStatus(session.tenantId, permissionFlags, { dbUserId })

  return {
    gettingStarted,
    user: {
      displayName: session.displayName,
      email: session.email,
    },
  }
}
