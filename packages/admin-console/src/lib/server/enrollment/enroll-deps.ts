import { nowMs } from "@vindcom/admin-console-core/clock"
import { EnrollmentProtocol } from "@vindcom/platform-core/enrollment/protocol"
import { canonicalConsoleUrl } from "./console-origin"
import type { EnrollDeps } from "./enroll-service"
import { openEnrollmentKey } from "./enrollment-key"
import { activateEnrollment, findEnrollmentToken, makThumbprintInUse } from "./enrollment-repository"
import { reserveNonce } from "./nonce-store"
import { loadEnrollmentSigner } from "./signing"

export function enrollDeps(): EnrollDeps {
  return {
    canonicalConsoleUrl,
    now: () => new Date(nowMs()),
    findToken: findEnrollmentToken,
    openKey: openEnrollmentKey,
    reserveNonce: (nonce) => reserveNonce("enroll", nonce, EnrollmentProtocol.NONCE_TTL_SECONDS),
    makInUse: makThumbprintInUse,
    activate: activateEnrollment,
    loadSigner: loadEnrollmentSigner,
  }
}
