import { auditAuthEvent } from "./auth"
import { revokeRefreshFamily, takeReplayedRefresh } from "./oidc-authz"
import { CONSOLE_SUBJECT_SPACE } from "#lib/server/subject-space.ts"

export namespace RefreshTokenReplay {
  export const AUDIT_REASON = "local.refresh_replay_detected"
  export const TOKEN_PATH = "/api/oidc/token"

  export async function respond(token: string): Promise<boolean> {
    const replay = await takeReplayedRefresh(token)
    if (replay?.kind !== "replayed") return false
    await revokeRefreshFamily(replay.used.family)
    await auditAuthEvent("auth_failure", {
      tenantId: replay.used.tid,
      userId: replay.used.sub,
      subjectSpace: CONSOLE_SUBJECT_SPACE,
      path: TOKEN_PATH,
      reason: AUDIT_REASON,
    })
    return true
  }
}
