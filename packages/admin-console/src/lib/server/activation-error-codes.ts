import { z } from "zod"

export const ACTIVATION_ERROR_CODE_HEADER = "x-ellmgate-error-code"

export const ACTIVATION_SERVER_ERROR_CODES = [
  "invalid_request",
  "license_signature_invalid",
  "heartbeat_stale",
  "sent_at_required",
  "unauthorized",
  "forbidden",
  "cross_site_request",
  "tenant_mismatch",
  "license_revoked",
  "tenant_suspended",
  "license_tier_unsupported",
  "heartbeat_signature_required",
  "heartbeat_signature_invalid",
  "no_active_license",
  "no_usable_license",
  "registration_token_invalid",
  "unlimited_license_protected",
  "redirect_url_not_allowed",
  "license_key_unknown",
  "not_found",
  "method_not_allowed",
  "conflict",
  "heartbeat_replayed",
  "license_not_current",
  "tenant_operator_provisioned",
  "license_request_pending",
  "license_request_not_pending",
  "license_already_revoked",
  "tenant_exists",
  "enterprise_license_active",
  "gone",
  "license_expired",
  "payload_too_large",
  "rate_limited",
  "internal_error",
  "service_unavailable",
  "license_verification_unavailable",
  "license_signing_unavailable",
  "request_encryption_unavailable",
  "billing_not_enabled",
  "sso_unavailable",
] as const

export const ActivationServerErrorCodeSchema = z.enum(ACTIVATION_SERVER_ERROR_CODES)
export type ActivationServerErrorCode = z.infer<typeof ActivationServerErrorCodeSchema>

const MAX_ERROR_CODE_LENGTH = 64

export const ACTIVATION_SERVER_ERROR_TEXT: Readonly<Record<ActivationServerErrorCode, string | null>> = {
  invalid_request: null,
  license_signature_invalid:
    "The activation server could not verify this licence key. Check that it was copied in full.",
  heartbeat_stale: "The activation server refused a stale heartbeat. Check that this server's clock is correct.",
  sent_at_required: "The activation server requires timestamped heartbeats. Update the admin console.",
  unauthorized: null,
  forbidden: null,
  cross_site_request: "The activation server rejected the request as cross-site.",
  tenant_mismatch: "This licence key is not bound to this deployment.",
  license_revoked: "This licence key has been revoked.",
  tenant_suspended: "This deployment is suspended on the activation server.",
  license_tier_unsupported: "This licence tier is no longer supported.",
  heartbeat_signature_required: "The activation server requires a signed heartbeat from this deployment.",
  heartbeat_signature_invalid: "The activation server did not accept this deployment's heartbeat signature.",
  no_active_license: "The activation server has no active licence for this deployment.",
  no_usable_license: "The activation server has no usable licence for this deployment.",
  registration_token_invalid: "The activation server did not accept this deployment's registration token.",
  unlimited_license_protected: "An unlimited licence cannot be deactivated from the console.",
  redirect_url_not_allowed: "The activation server does not allow this redirect address.",
  license_key_unknown: null,
  not_found: "The activation server could not find what this console asked for. Update the admin console.",
  method_not_allowed: "The activation server does not support this request. Update the admin console.",
  conflict: "The activation server reported a conflict with the current licence state. Refresh and try again.",
  heartbeat_replayed: "The activation server rejected a repeated heartbeat.",
  license_not_current: "This licence key is not this deployment's current licence.",
  tenant_operator_provisioned:
    "This deployment was provisioned by VINDCOM. Use the tenant API credentials it was issued with.",
  license_request_pending: "An Enterprise licence request is already pending for this deployment.",
  license_request_not_pending: "This Enterprise licence request is no longer pending.",
  license_already_revoked: "This licence key is already revoked.",
  tenant_exists: "This deployment is already registered with the activation server.",
  enterprise_license_active: "This deployment already has an active Enterprise licence.",
  gone: "The activation server no longer offers this request. Update the admin console.",
  license_expired: "This licence key has expired.",
  payload_too_large: "The request was too large for the activation server.",
  rate_limited: null,
  internal_error: null,
  service_unavailable: null,
  license_verification_unavailable: "The activation server cannot verify licences right now. Try again later.",
  license_signing_unavailable: "The activation server cannot issue licences right now. Try again later.",
  request_encryption_unavailable: "The activation server cannot accept Enterprise licence requests right now.",
  billing_not_enabled: "Billing is not enabled on the activation server.",
  sso_unavailable: "The activation server's sign-in is unavailable. Try again later.",
}

const REFUSALS_ON_MERITS: ReadonlySet<ActivationServerErrorCode> = new Set([
  "license_signature_invalid",
  "tenant_mismatch",
  "license_revoked",
  "tenant_suspended",
  "license_tier_unsupported",
  "no_active_license",
  "no_usable_license",
  "unlimited_license_protected",
  "license_not_current",
  "license_expired",
])

export function isRefusalOnMerits(code: ActivationServerErrorCode): boolean {
  return REFUSALS_ON_MERITS.has(code)
}

export function readActivationServerErrorCode(headers: Headers): ActivationServerErrorCode | null {
  const raw = headers.get(ACTIVATION_ERROR_CODE_HEADER)?.trim() ?? ""
  if (raw.length === 0 || raw.length > MAX_ERROR_CODE_LENGTH) return null
  const parsed = ActivationServerErrorCodeSchema.safeParse(raw)
  return parsed.success ? parsed.data : null
}

export function hasActivationServerErrorCode(headers: Headers): boolean {
  return (headers.get(ACTIVATION_ERROR_CODE_HEADER)?.trim() ?? "").length > 0
}

export function activationServerErrorText(code: ActivationServerErrorCode | null): string | null {
  return code === null ? null : ACTIVATION_SERVER_ERROR_TEXT[code]
}
