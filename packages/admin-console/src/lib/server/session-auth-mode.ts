import { resolveAuthMode } from "#lib/server/auth-mode.ts"
import { SessionStore, type SessionData } from "#lib/server/session-store.ts"

const LOCAL_IDP_TYPE = "local"

export async function sessionForAuthMode(session: SessionData | null): Promise<SessionData | null> {
  if (!session) return null
  if (session.idpType === LOCAL_IDP_TYPE || resolveAuthMode() !== "local") return session
  await SessionStore.destroy(session.id)
  return null
}
