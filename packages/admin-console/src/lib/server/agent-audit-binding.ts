import { createHash } from "node:crypto"
import { ApiError } from "#lib/server/api-utils.ts"

export const DEVICE_BOUND_ELSEWHERE_CODE = "audit_device_bound_elsewhere"
const DEVICE_BOUND_ELSEWHERE_MESSAGE = "This device's audit trail belongs to another account"

export type AuditCallerIdentity = {
  readonly tenantId: string
  readonly userId: string
  readonly subjectSpace?: string
}

export type AuditEnrollment = {
  readonly activation: { readonly id: string } | null
  readonly userKey: { readonly key: { readonly id: string } } | null
}

export type DeviceAuditScope = {
  readonly caller: string
  readonly enrollment: string
}

export function auditCallerKey(identity: AuditCallerIdentity): string {
  return createHash("sha256")
    .update([identity.tenantId, identity.subjectSpace ?? "", identity.userId].join("\u0000"))
    .digest("hex")
}

export function auditEnrollmentKey(enrollment: AuditEnrollment): string {
  if (enrollment.activation) return `activation:${enrollment.activation.id}`
  if (enrollment.userKey) return `user-key:${enrollment.userKey.key.id}`
  return "none"
}

export function deviceAuditScope(identity: AuditCallerIdentity, enrollment: AuditEnrollment): DeviceAuditScope {
  return { caller: auditCallerKey(identity), enrollment: auditEnrollmentKey(enrollment) }
}

export function isBoundElsewhere(boundCaller: string | null, scope: DeviceAuditScope): boolean {
  return boundCaller !== null && boundCaller !== scope.caller
}

export function deviceBoundElsewhereError(): ApiError {
  return new ApiError(403, DEVICE_BOUND_ELSEWHERE_MESSAGE, DEVICE_BOUND_ELSEWHERE_CODE)
}
