import type { AuthContext } from "#lib/server/auth.ts"
import type { SessionData } from "#lib/server/session-store.ts"
import { idpSubjectSpace } from "#lib/server/subject-space.ts"

export function sessionAuthContext(session: SessionData): AuthContext {
  return {
    tenantId: session.tenantId,
    userId: session.userId,
    subjectSpace: idpSubjectSpace(session.idpType),
    email: session.email,
    roles: session.groups,
    session,
  }
}
