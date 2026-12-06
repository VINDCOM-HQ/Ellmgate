import { EnrollmentProtocol } from "@vindcom/platform-core/enrollment/protocol"
import type { MachineAttestationKey } from "@vindcom/platform-core/enrollment/mak"
import { UserKeyDocuments } from "@vindcom/platform-core/enrollment/user-key-documents"
import { UserKeyHeaders } from "@vindcom/platform-core/enrollment/user-key-headers"
import { UserKeyProtocol } from "@vindcom/platform-core/enrollment/user-key-protocol"
import type { USER_KEY_STATUS_REASONS, USER_KEY_STATUSES } from "#schema/enrollment-user-key.sql.ts"
import { withinProofWindow } from "./proof-window"

export type UserKeyRecord = {
  readonly id: string
  readonly tenantId: string
  readonly activationId: string
  readonly userId: string | null
  readonly keyPub: string
  readonly keyThumbprint: string
  readonly binding: UserKeyProtocol.Binding
  readonly status: (typeof USER_KEY_STATUSES)[number]
  readonly statusReason: (typeof USER_KEY_STATUS_REASONS)[number] | null
  readonly attestedAt: Date | null
  readonly lastSeenAt: Date | null
  readonly closedAt: Date | null
  readonly activation: {
    readonly status: "active" | "revoked" | "unenrolled"
    readonly revokedAt: Date | null
    readonly makPub: MachineAttestationKey.PublicKey | null
    readonly makThumbprint: string | null
    readonly deviceKeyThumbprint: string
  }
}

export type UserKeyProofDeps = {
  readonly now: () => Date
  readonly findUserKey: (userKeyId: string) => Promise<UserKeyRecord | null>
  readonly reserveNonce: (userKeyId: string, nonce: string) => Promise<boolean>
  readonly callerUserId: () => Promise<string | null>
  readonly revokeForSubjectMismatch: (key: UserKeyRecord, callerUserId: string | null) => Promise<void>
  readonly isBlocked: (activationId: string, userId: string) => Promise<boolean>
  readonly recordAttestation: (key: UserKeyRecord, now: Date) => Promise<void>
  readonly touch: (key: UserKeyRecord, now: Date) => Promise<void>
}

export type UserKeyProofFailure =
  | "unknown_key"
  | "foreign_tenant"
  | "enrollment_mismatch"
  | "stale"
  | "bad_signature"
  | "replayed_nonce"
  | "subject_mismatch"
  | "superseded"
  | "expired"
  | "relinquished"
  | "unenrolled"
  | "bad_attestation"

const PROOF_FAILURE_REASONS: Readonly<Record<UserKeyProofFailure, UserKeyProtocol.DeviceProofReason>> = {
  unknown_key: "unknown_key",
  foreign_tenant: "unknown_key",
  enrollment_mismatch: "unknown_key",
  bad_signature: "bad_signature",
  subject_mismatch: "revoked",
  superseded: "revoked",
  expired: "revoked",
  relinquished: "revoked",
  unenrolled: "revoked",
  stale: "retry",
  replayed_nonce: "retry",
  bad_attestation: "retry",
}

export function deviceProofReason(failure: UserKeyProofFailure): UserKeyProtocol.DeviceProofReason {
  return PROOF_FAILURE_REASONS[failure]
}

export type UserKeyOutcome =
  | { readonly kind: "invalid"; readonly reason: UserKeyProofFailure }
  | { readonly kind: "unavailable" }
  | {
      readonly kind: "revoked"
      readonly key: UserKeyRecord
      readonly scope: UserKeyDocuments.Scope
      readonly reregister: boolean
      readonly nonce: string
    }
  | {
      readonly kind: "verified"
      readonly key: UserKeyRecord
      readonly attested: boolean
      readonly proof: UserKeyProtocol.UserKeyProof
    }

export type UserKeyProofInput = {
  readonly proof: UserKeyProtocol.UserKeyProof
  readonly attestation: string | null
  readonly purpose: EnrollmentProtocol.DeviceProofPurpose
  readonly tenantId: string
  readonly bearerHash: string
}

function invalid(reason: UserKeyProofFailure): UserKeyOutcome {
  return { kind: "invalid", reason }
}

async function verifiedKey(
  deps: UserKeyProofDeps,
  input: UserKeyProofInput,
): Promise<{ readonly key: UserKeyRecord } | UserKeyOutcome> {
  const key = await deps.findUserKey(input.proof.userKeyId)
  if (!key) return invalid("unknown_key")
  if (key.tenantId !== input.tenantId) return invalid("foreign_tenant")
  if (key.activationId !== input.proof.enrollmentId) return invalid("enrollment_mismatch")
  if (!withinProofWindow(input.proof.ts, deps.now())) return invalid("stale")
  if (!(await UserKeyHeaders.verifyUserKeyProof(key.keyPub, input.purpose, input.proof, input.bearerHash))) {
    return invalid("bad_signature")
  }
  try {
    if (!(await deps.reserveNonce(key.id, input.proof.nonce))) return invalid("replayed_nonce")
  } catch {
    return { kind: "unavailable" }
  }
  return { key }
}

async function statusOutcome(
  deps: UserKeyProofDeps,
  key: UserKeyRecord,
  nonce: string,
): Promise<UserKeyOutcome | null> {
  if (key.activation.status === "unenrolled") return invalid("unenrolled")
  if (key.activation.status === "revoked") return { kind: "revoked", key, scope: "machine", reregister: false, nonce }
  switch (key.status) {
    case "active":
      return null
    case "revoked": {
      const blocked = key.userId ? await deps.isBlocked(key.activationId, key.userId) : false
      return { kind: "revoked", key, scope: "user_key", reregister: !blocked, nonce }
    }
    case "superseded":
    case "expired":
    case "relinquished":
      return invalid(key.status)
  }
}

async function attestationOutcome(
  deps: UserKeyProofDeps,
  key: UserKeyRecord,
  input: UserKeyProofInput,
): Promise<boolean | UserKeyOutcome> {
  if (input.attestation === null) return false
  const mak = key.activation.makPub
  if (!mak) return invalid("bad_attestation")
  const valid = await UserKeyHeaders.verifyMakHeartbeat(mak, input.proof, input.bearerHash, input.attestation)
  if (!valid) return invalid("bad_attestation")
  await deps.recordAttestation(key, deps.now())
  return true
}

export async function checkUserKeyProof(deps: UserKeyProofDeps, input: UserKeyProofInput): Promise<UserKeyOutcome> {
  const checked = await verifiedKey(deps, input)
  if ("kind" in checked) return checked
  const { key } = checked
  if (input.purpose === "relinquish") return { kind: "verified", key, attested: false, proof: input.proof }

  const callerUserId = await deps.callerUserId()
  if (key.userId === null || key.userId !== callerUserId) {
    await deps.revokeForSubjectMismatch(key, callerUserId)
    return invalid("subject_mismatch")
  }
  const status = await statusOutcome(deps, key, input.proof.nonce)
  if (status) return status
  const attested = await attestationOutcome(deps, key, input)
  if (typeof attested !== "boolean") return attested
  await deps.touch(key, deps.now())
  return { kind: "verified", key, attested, proof: input.proof }
}

export function revocationNoticeV2Body(outcome: Extract<UserKeyOutcome, { kind: "revoked" }>, now: Date): string {
  const revokedAt =
    outcome.scope === "machine"
      ? outcome.key.activation.revokedAt
      : (outcome.key.closedAt ?? outcome.key.activation.revokedAt)
  const notice: UserKeyDocuments.RevocationNoticeV2 = {
    v: UserKeyProtocol.VERSION_2,
    code: EnrollmentProtocol.ENROLLMENT_REVOKED,
    scope: outcome.scope,
    enrollment: { state: "revoked", enrollmentId: outcome.key.activationId },
    userKeyId: outcome.key.id,
    reregister: outcome.reregister,
    revokedAt: (revokedAt ?? now).toISOString(),
  }
  return JSON.stringify(UserKeyDocuments.RevocationNoticeV2.parse(notice))
}
