import { and, eq } from "drizzle-orm"
import { db } from "#db"
import { userTable } from "#schema"
import { auditAuthEvent } from "./auth"
import { CredentialStateStore } from "./credential-state-store"
import { revokeRefreshFamily, takeReplayedCode, type UsedCode } from "./oidc-authz"
import { revokeUserCredentials } from "./user-credential-revocation"
import { CONSOLE_SUBJECT_SPACE } from "#lib/server/subject-space.ts"

export namespace AuthorizationCodeReplay {
  export const AUDIT_REASON = "local.code_replay_detected"
  export const TOKEN_PATH = "/api/oidc/token"

  async function bumpCredentials(used: UsedCode): Promise<void> {
    await db()
      .update(userTable)
      .set(CredentialStateStore.bump())
      .where(and(eq(userTable.tenantId, used.tid), eq(userTable.id, used.sub)))
  }

  export async function respond(code: string): Promise<boolean> {
    const used = await takeReplayedCode(code)
    if (!used) return false
    await revokeRefreshFamily(used.family)
    await bumpCredentials(used)
    await revokeUserCredentials({ tenantId: used.tid, userUuid: used.sub, subjects: [used.sub] })
    await auditAuthEvent("auth_failure", {
      tenantId: used.tid,
      userId: used.sub,
      subjectSpace: CONSOLE_SUBJECT_SPACE,
      path: TOKEN_PATH,
      reason: AUDIT_REASON,
    })
    return true
  }
}
