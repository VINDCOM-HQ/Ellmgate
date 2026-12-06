import type { DeviceActivation } from "./device-proof"
import { attestationFresh, type CertifiedKey } from "./device-cert"
import type { VerifiedUserKey } from "./enforcement"

export type EnrolledDeviceRefusal = "no_proof" | "asserted" | "attestation_stale" | "no_mak" | "machine_proof"

export type ProofResult = {
  readonly activation: DeviceActivation | null
  readonly userKey: VerifiedUserKey | null
}

export type EnrolledDevicePolicy = {
  readonly required: boolean
  readonly attestationMaxAgeHours: number
  readonly now: Date
}

function effectiveAttestation(userKey: VerifiedUserKey, now: Date) {
  return userKey.attested
    ? { binding: "machine_attested" as const, attestedAt: now }
    : { binding: userKey.key.binding, attestedAt: userKey.key.attestedAt }
}

export function enrolledDeviceRefusal(result: ProofResult, policy: EnrolledDevicePolicy): EnrolledDeviceRefusal | null {
  if (!policy.required) return null
  if (result.userKey) {
    if (!result.userKey.key.activation.makPub) return "no_mak"
    const effective = effectiveAttestation(result.userKey, policy.now)
    if (effective.binding !== "machine_attested") return "asserted"
    return attestationFresh(effective.attestedAt, policy.now, policy.attestationMaxAgeHours)
      ? null
      : "attestation_stale"
  }
  if (result.activation) return result.activation.scope === "user" ? null : "machine_proof"
  return "no_proof"
}

export async function certificateSubject(
  result: ProofResult,
  provisionedUserId: () => Promise<string | null>,
): Promise<string | null> {
  if (result.userKey) return result.userKey.key.userId
  return provisionedUserId()
}

export function certifiedKeyFor(result: ProofResult, now: Date): CertifiedKey | null {
  if (result.userKey) {
    const { key } = result.userKey
    const effective = effectiveAttestation(result.userKey, now)
    return {
      userKeyId: key.id,
      userKeyPub: key.keyPub,
      userKeyThumbprint: key.keyThumbprint,
      enrollmentId: key.activationId,
      deviceKeyThumbprint: key.activation.deviceKeyThumbprint,
      binding: effective.binding,
      attestedAt: effective.binding === "machine_attested" ? effective.attestedAt : null,
    }
  }
  if (!result.activation || result.activation.scope !== "user") return null
  return {
    userKeyId: result.activation.id,
    userKeyPub: result.activation.deviceKeyPub,
    userKeyThumbprint: result.activation.deviceKeyThumbprint,
    enrollmentId: result.activation.id,
    deviceKeyThumbprint: result.activation.deviceKeyThumbprint,
    binding: "user_enrollment",
    attestedAt: null,
  }
}

const MAX_SAMPLER_KEYS = 10_000

export class RefusalSampler {
  private readonly seen = new Map<string, number>()

  constructor(private readonly windowMs: number) {}

  allow(key: string, nowMs: number): boolean {
    const last = this.seen.get(key)
    if (last !== undefined && nowMs - last <= this.windowMs) return false
    if (this.seen.size >= MAX_SAMPLER_KEYS) this.seen.clear()
    this.seen.set(key, nowMs)
    return true
  }
}
