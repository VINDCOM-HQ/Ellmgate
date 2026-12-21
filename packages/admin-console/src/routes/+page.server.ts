import { redirect } from "@sveltejs/kit"
import { SessionStore } from "#lib/server/session-store.ts"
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

  return {}
}
