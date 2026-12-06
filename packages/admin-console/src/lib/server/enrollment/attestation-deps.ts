import { nowMs } from "@vindcom/admin-console-core/clock"
import { canonicalConsoleUrl } from "./console-origin"
import { deviceProofDeps } from "./activation-store"
import { checkDeviceProof } from "./device-proof"
import { makInUseElsewhere, persistMachineAttestation } from "./attestation-repository"
import type { AttestDeps } from "./machine-attestation-service"
import { signRevocation } from "./signing"
import { loadUserKeySigner } from "./user-key-signing"
import { allowEnrollmentRequest } from "./rate-limits"

export function attestDeps(): AttestDeps {
  return {
    now: () => new Date(nowMs()),
    canonicalConsoleUrl,
    checkProof: (headers) => checkDeviceProof(deviceProofDeps(), headers, "attest"),
    makInUseElsewhere,
    loadSigner: loadUserKeySigner,
    persist: persistMachineAttestation,
    signRevocation,
    allow: (enrollmentId) => allowEnrollmentRequest("attest", { subject: enrollmentId }),
  }
}
