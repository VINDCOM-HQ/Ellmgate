import { nowMs } from "@vindcom/admin-console-core/clock"
import { EnrollmentProtocol } from "@vindcom/platform-core/enrollment/protocol"
import { UserKeyHeaders } from "@vindcom/platform-core/enrollment/user-key-headers"
import type { UserKeyProtocol } from "@vindcom/platform-core/enrollment/user-key-protocol"
import { logger } from "#lib/server/server-logger.ts"
import { checkDeviceProof, type DeviceActivation, type DeviceProofDeps } from "./device-proof"
import {
  checkUserKeyProof,
  deviceProofReason,
  revocationNoticeV2Body,
  type UserKeyOutcome,
  type UserKeyProofDeps,
  type UserKeyRecord,
} from "./user-key-proof"
import { apiErrorResponse } from "#lib/server/api-utils.ts"
import { signedRevocationResponse } from "./user-key-http"

export type RevocationSigner = (input: {
  readonly tenantId: string
  readonly principal: string
  readonly audience: string
  readonly nonce?: string
  readonly rawBody: string
}) => Promise<string>

export type RevocationV2Signer = (input: {
  readonly userKeyId: string
  readonly nonce: string
  readonly audience: string
  readonly rawBody: string
}) => Promise<string>

export type VerifiedUserKey = { readonly key: UserKeyRecord; readonly attested: boolean }

export type EnforcementResult =
  | {
      readonly kind: "continue"
      readonly activation: DeviceActivation | null
      readonly userKey: VerifiedUserKey | null
    }
  | { readonly kind: "respond"; readonly response: Response }

export type UserKeyEnforcement = {
  readonly deps: UserKeyProofDeps
  readonly bearerHash: string | null
  readonly signV2: RevocationV2Signer
}

const NO_STORE = { "cache-control": "no-store" }

export function deviceProofFailedResponse(reason?: UserKeyProtocol.DeviceProofReason): Response {
  return apiErrorResponse(
    {
      status: 401,
      code: EnrollmentProtocol.DEVICE_PROOF_FAILED,
      message: "The device enrolment proof was not accepted.",
      ...(reason ? { details: { reason } } : {}),
    },
    NO_STORE,
  )
}

export function deviceProofUnavailableResponse(): Response {
  return apiErrorResponse(
    {
      status: 503,
      code: "device_proof_unavailable",
      message: "Device enrolment cannot be checked right now. Try again shortly.",
      retryAfterSeconds: 30,
    },
    NO_STORE,
  )
}

export async function revocationNotice(
  activation: DeviceActivation,
  nonce: string,
  sign: RevocationSigner,
): Promise<Response> {
  const notice: EnrollmentProtocol.RevocationNotice = {
    v: EnrollmentProtocol.VERSION,
    code: EnrollmentProtocol.ENROLLMENT_REVOKED,
    enrollment: { state: "revoked", enrollmentId: activation.id },
    revokedAt: (activation.revokedAt ?? new Date(nowMs())).toISOString(),
  }
  const rawBody = JSON.stringify(EnrollmentProtocol.RevocationNotice.parse(notice))
  const signature = await sign({
    tenantId: activation.tenantId,
    principal: activation.id,
    audience: activation.deviceKeyThumbprint,
    nonce,
    rawBody,
  })
  return signedRevocationResponse(rawBody, signature)
}

export async function revocationNoticeV2(
  outcome: Extract<UserKeyOutcome, { kind: "revoked" }>,
  sign: RevocationV2Signer,
  now: Date = new Date(nowMs()),
): Promise<Response> {
  const rawBody = revocationNoticeV2Body(outcome, now)
  const signature = await sign({
    userKeyId: outcome.key.id,
    nonce: outcome.nonce,
    audience: outcome.key.keyThumbprint,
    rawBody,
  })
  return signedRevocationResponse(rawBody, signature)
}

type EnforceInput = {
  readonly headers: Headers
  readonly purpose: EnrollmentProtocol.DeviceProofPurpose
  readonly tenantId: string
  readonly deps: DeviceProofDeps
  readonly sign: RevocationSigner
  readonly userKey?: UserKeyEnforcement
}

async function enforceUserKey(
  input: EnforceInput,
  read: Extract<UserKeyHeaders.ProofHeaders, { kind: "user-key" }>,
): Promise<EnforcementResult> {
  const enforcement = input.userKey
  if (!enforcement || enforcement.bearerHash === null) {
    logger.warn("device enrolment proof refused", { purpose: input.purpose, reason: "no_bearer", kind: "user-key" })
    return { kind: "respond", response: deviceProofFailedResponse("retry") }
  }
  const outcome = await checkUserKeyProof(enforcement.deps, {
    proof: read.proof,
    attestation: read.machineAttestation,
    purpose: input.purpose,
    tenantId: input.tenantId,
    bearerHash: enforcement.bearerHash,
  })
  switch (outcome.kind) {
    case "unavailable":
      logger.error("user key proof store unavailable", { purpose: input.purpose })
      return { kind: "respond", response: deviceProofUnavailableResponse() }
    case "invalid":
      logger.warn("device enrolment proof refused", {
        purpose: input.purpose,
        reason: outcome.reason,
        kind: "user-key",
      })
      return { kind: "respond", response: deviceProofFailedResponse(deviceProofReason(outcome.reason)) }
    case "revoked":
      logger.warn("revoked user key refused", {
        purpose: input.purpose,
        userKeyId: outcome.key.id,
        scope: outcome.scope,
      })
      return { kind: "respond", response: await revocationNoticeV2(outcome, enforcement.signV2) }
    case "verified":
      return { kind: "continue", activation: null, userKey: { key: outcome.key, attested: outcome.attested } }
  }
}

async function enforceDevice(input: EnforceInput): Promise<EnforcementResult> {
  const outcome = await checkDeviceProof(input.deps, input.headers, input.purpose, input.tenantId)
  switch (outcome.kind) {
    case "absent":
      return { kind: "continue", activation: null, userKey: null }
    case "unavailable":
      logger.error("device enrolment proof store unavailable", { purpose: input.purpose })
      return { kind: "respond", response: deviceProofUnavailableResponse() }
    case "invalid":
      logger.warn("device enrolment proof refused", { purpose: input.purpose, reason: outcome.reason })
      return { kind: "respond", response: deviceProofFailedResponse() }
    case "verified":
      break
  }
  if (outcome.activation.status === "revoked") {
    logger.warn("revoked device refused", { purpose: input.purpose, enrollmentId: outcome.activation.id })
    return {
      kind: "respond",
      response: await revocationNotice(outcome.activation, outcome.proof.nonce, input.sign),
    }
  }
  if (outcome.activation.status === "unenrolled") {
    logger.warn("device enrolment proof refused", { purpose: input.purpose, reason: "unenrolled" })
    return { kind: "respond", response: deviceProofFailedResponse() }
  }
  return { kind: "continue", activation: outcome.activation, userKey: null }
}

export async function enforceDeviceEnrollment(input: EnforceInput): Promise<EnforcementResult> {
  const read = UserKeyHeaders.readProofHeaders(input.headers, input.purpose)
  if (read.kind === "user-key") return enforceUserKey(input, read)
  return enforceDevice(input)
}
