import { nowMs } from "@vindcom/admin-console-core/clock"
import { EnrollmentProtocol } from "@vindcom/platform-core/enrollment/protocol"
import { canonicalConsoleUrl } from "./console-origin"
import { reserveNonce } from "./nonce-store"
import { allowEnrollmentRequest } from "./rate-limits"
import type { RegisterDeps } from "./user-key-register-service"
import { findRegisterActivation, isUserKeyBlocked, persistUserKey, userKeyThumbprintInUse } from "./user-key-repository"
import { loadUserKeyPolicy } from "./user-key-policy"
import { loadUserKeySigner } from "./user-key-signing"

export function registerDeps(): RegisterDeps {
  return {
    now: () => new Date(nowMs()),
    canonicalConsoleUrl,
    findActivation: findRegisterActivation,
    isBlocked: isUserKeyBlocked,
    thumbprintInUse: userKeyThumbprintInUse,
    reserveNonce: (enrollmentId, nonce) =>
      reserveNonce("user-key-reg", `${enrollmentId}:${nonce}`, EnrollmentProtocol.NONCE_TTL_SECONDS),
    loadSigner: loadUserKeySigner,
    loadPolicy: loadUserKeyPolicy,
    persist: persistUserKey,
    allowTargets: async (input) =>
      (await allowEnrollmentRequest("user-key", { subject: input.subject })) &&
      (await allowEnrollmentRequest("user-key", { enrollment: input.enrollmentId })) &&
      (!input.attested || (await allowEnrollmentRequest("user-key", { attested: input.enrollmentId }))),
  }
}
