import { ConfigSignature } from "@vindcom/platform-core/security/config-signature"
import { EnrollmentProtocol } from "@vindcom/platform-core/enrollment/protocol"
import { NO_STORE } from "./http"
import { apiErrorResponse } from "#lib/server/api-utils.ts"

const MESSAGES: Readonly<Record<string, string>> = {
  user_key_failed: "The device key registration was not accepted.",
  user_key_blocked: "Access to this device was removed. Ask IT to restore it.",
  account_suspended: "Your account has been suspended by your organisation.",
  user_key_cap_reached: "This device has reached its limit of registered users. Ask IT to raise it.",
  user_key_unavailable: "Device key registration is temporarily unavailable. Try again shortly.",
  authentication_failed: "Authentication failed.",
  machine_attestation_failed: "The machine attestation key was not accepted.",
  machine_attestation_unavailable: "Machine attestation is temporarily unavailable. Try again shortly.",
  mak_already_registered: "This enrolment already has a machine attestation key. Replace it explicitly.",
  device_proof_failed: "The device enrolment proof was not accepted.",
  device_proof_unavailable: "Device enrolment cannot be checked right now. Try again shortly.",
  enrolled_device_required: "This organisation requires an enrolled device. Ask IT to enrol this device.",
  [EnrollmentProtocol.ENROLLMENT_REVOKED]: "This device's enrolment was revoked.",
}

export function fixedErrorResponse(status: number, code: string): Response {
  return apiErrorResponse(
    {
      status,
      code,
      message: MESSAGES[code] ?? "The request was not accepted.",
      ...(status === 503 ? { retryAfterSeconds: 30 } : {}),
    },
    NO_STORE,
  )
}

export function signedJsonResponse(rawBody: string, signature: string): Response {
  return new Response(rawBody, {
    status: 200,
    headers: { "content-type": "application/json", ...NO_STORE, [ConfigSignature.SIGNATURE_HEADER]: signature },
  })
}

export function signedRevocationResponse(notice: string, signature: string): Response {
  return apiErrorResponse(
    {
      status: 403,
      code: EnrollmentProtocol.ENROLLMENT_REVOKED,
      message: MESSAGES[EnrollmentProtocol.ENROLLMENT_REVOKED] ?? "The request was not accepted.",
      details: { notice },
    },
    { ...NO_STORE, [ConfigSignature.SIGNATURE_HEADER]: signature },
  )
}
