import { EnrollmentProtocol } from "@vindcom/platform-core/enrollment/protocol"
import { UserKeyHeaders } from "@vindcom/platform-core/enrollment/user-key-headers"
import { withinProofWindow } from "./proof-window"

export const BOT_REPLICA_SCOPE = "bot_replica"
const BOT_REPLICA_PURPOSE: EnrollmentProtocol.DeviceProofPurpose = "unenroll"

export type ActivationStatus = "active" | "revoked" | "unenrolled"

export type DeviceActivation = {
  readonly id: string
  readonly tenantId: string
  readonly status: ActivationStatus
  readonly deviceKeyPub: string
  readonly deviceKeyThumbprint: string
  readonly revokedAt: Date | null
  readonly makThumbprint: string | null
  readonly scope: "machine" | "user" | "bot_replica" | null
}

export type DeviceProofDeps = {
  readonly now: () => Date
  readonly findActivation: (enrollmentId: string) => Promise<DeviceActivation | null>
  readonly reserveNonce: (enrollmentId: string, nonce: string) => Promise<boolean>
}

export type DeviceProofFailure =
  | "malformed"
  | "unknown_activation"
  | "foreign_tenant"
  | "stale"
  | "bad_signature"
  | "replayed_nonce"

export type DeviceProofOutcome =
  | { readonly kind: "absent" }
  | { readonly kind: "invalid"; readonly reason: DeviceProofFailure }
  | { readonly kind: "unavailable" }
  | {
      readonly kind: "verified"
      readonly activation: DeviceActivation
      readonly proof: EnrollmentProtocol.DeviceProof
    }

function invalid(reason: DeviceProofFailure): DeviceProofOutcome {
  return { kind: "invalid", reason }
}

export async function checkDeviceProof(
  deps: DeviceProofDeps,
  headers: Headers,
  purpose: EnrollmentProtocol.DeviceProofPurpose,
  expectedTenantId?: string,
): Promise<DeviceProofOutcome> {
  const read = UserKeyHeaders.readProofHeaders(headers, purpose)
  if (read.kind === "absent") return { kind: "absent" }
  if (read.kind !== "device") return invalid("malformed")
  const { proof } = read

  const activation = await deps.findActivation(proof.enrollmentId)
  if (!activation) return invalid("unknown_activation")
  if (activation.scope === BOT_REPLICA_SCOPE && purpose !== BOT_REPLICA_PURPOSE) return invalid("unknown_activation")
  if (expectedTenantId !== undefined && activation.tenantId !== expectedTenantId) return invalid("foreign_tenant")
  if (!withinProofWindow(proof.ts, deps.now())) return invalid("stale")
  if (!(await EnrollmentProtocol.verifyDeviceProof(activation.deviceKeyPub, purpose, proof))) {
    return invalid("bad_signature")
  }

  try {
    if (!(await deps.reserveNonce(activation.id, proof.nonce))) return invalid("replayed_nonce")
  } catch {
    return { kind: "unavailable" }
  }
  return { kind: "verified", activation, proof }
}
