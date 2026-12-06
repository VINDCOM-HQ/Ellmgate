import { nowMs } from "@vindcom/admin-console-core/clock"
import { EnrollmentProtocol } from "@vindcom/platform-core/enrollment/protocol"
import { UserKeyHeaders } from "@vindcom/platform-core/enrollment/user-key-headers"
import type { AuthContext } from "#lib/server/auth.ts"
import { requireDeviceAuth } from "#lib/server/device-route-auth.ts"
import { DefinitiveAuthRefusal } from "#lib/server/definitive-auth-refusal.ts"
import { findAgentCallerUser } from "#lib/server/agent-caller.ts"
import { logger } from "#lib/server/server-logger.ts"
import type { SubjectSpace } from "#lib/server/subject-space.ts"
import { reserveNonce } from "./nonce-store"
import { trustedClientAddress } from "./rate-limits"
import { bearerHashOf } from "./bearer-hash"
import type { GatePurpose } from "./request-gate"
import type { UserKeyRecord } from "./user-key-proof"
import { revokeUserKeysForUser } from "./user-key-revocation"
import { findUserKeyRecord } from "./user-key-store"

export type DefinitiveRefusalDeps = {
  readonly findUserKey: (userKeyId: string) => Promise<UserKeyRecord | null>
  readonly reserveNonce: (userKeyId: string, nonce: string) => Promise<boolean>
  readonly callerUserId: (tenantId: string, subject: string, space: SubjectSpace | undefined) => Promise<string | null>
  readonly revokeUserKeys: (tenantId: string, userId: string) => Promise<void>
}

const PROOF_WINDOW_SECONDS = EnrollmentProtocol.DEVICE_PROOF_WINDOW_SECONDS

export async function revokeOnDefinitiveRefusal(
  deps: DefinitiveRefusalDeps,
  request: Request,
  purpose: GatePurpose,
  error: unknown,
): Promise<boolean> {
  if (!(error instanceof DefinitiveAuthRefusal)) return false
  const read = UserKeyHeaders.readProofHeaders(request.headers, purpose)
  if (read.kind !== "user-key") return false
  const bearerHash = await bearerHashOf(request)
  if (!bearerHash) return false
  if (Math.abs(Math.floor(nowMs() / 1000) - read.proof.ts) > PROOF_WINDOW_SECONDS) return false
  const key = await deps.findUserKey(read.proof.userKeyId)
  if (!key || key.tenantId !== error.tenantId || key.activationId !== read.proof.enrollmentId) return false
  if (!(await UserKeyHeaders.verifyUserKeyProof(key.keyPub, purpose, read.proof, bearerHash))) return false
  if (!(await deps.reserveNonce(key.id, read.proof.nonce))) return false
  const callerUserId = await deps.callerUserId(error.tenantId, error.subject, error.subjectSpace)
  if (!callerUserId || key.userId !== callerUserId) return false
  await deps.revokeUserKeys(error.tenantId, callerUserId)
  return true
}

function definitiveRefusalDeps(clientAddress: string): DefinitiveRefusalDeps {
  return {
    findUserKey: findUserKeyRecord,
    reserveNonce: (userKeyId, nonce) =>
      reserveNonce("user-key", `${userKeyId}:${nonce}`, EnrollmentProtocol.NONCE_TTL_SECONDS),
    callerUserId: async (tenantId, subject, space) => (await findAgentCallerUser(tenantId, subject, space))?.id ?? null,
    revokeUserKeys: async (tenantId, userId) => {
      await revokeUserKeysForUser({ tenantId, userId, reason: "idp_refused", actor: null, clientAddress })
    },
  }
}

export async function requireAgentAuth(request: Request, purpose: GatePurpose): Promise<AuthContext> {
  try {
    return await requireDeviceAuth(request)
  } catch (error) {
    try {
      const revoked = await revokeOnDefinitiveRefusal(
        definitiveRefusalDeps(trustedClientAddress(request)),
        request,
        purpose,
        error,
      )
      if (revoked) logger.warn("user keys revoked after a definitive refusal", { event: "user_key", purpose })
    } catch (revocationError) {
      logger.error("definitive refusal revocation failed", {
        error: revocationError instanceof Error ? revocationError.message : String(revocationError),
      })
    }
    throw error
  }
}
