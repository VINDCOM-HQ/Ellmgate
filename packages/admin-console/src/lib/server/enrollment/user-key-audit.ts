import { SYSTEM_AUDIT_ACTOR_ID } from "#lib/server/audit-constants.ts"
import { ENROLLMENT_AUDIT_ACTOR_EMAIL } from "./enrollment-repository"

const MAX_ADDRESS_LENGTH = 45

export type UserKeyAuditAction =
  | "enrollment_mak_register"
  | "enrollment_mak_replace"
  | "enrollment_mak_duplicate_suspected"
  | "enrollment_user_key_register"
  | "enrollment_user_key_register_failed"
  | "enrollment_user_key_supersede"
  | "enrollment_user_key_revoke"
  | "enrollment_user_key_expire"
  | "enrollment_user_key_subject_mismatch"
  | "enrollment_user_key_cap_reached"
  | "enrollment_user_key_block_clear"
  | "enrollment_user_key_cap_change"
  | "enrollment_user_key_settings_change"
  | "tenant_require_enrolled_device_change"
  | "enrolled_device_required_refused"
  | "enrolled_device_would_refuse"
  | "gateway_device_refused"
  | "gateway_device_would_refuse"
  | "gateway_device_heartbeat_instance_limit"

export type AuditActor = {
  readonly actorId: string
  readonly actorEmail: string | null
  readonly ipAddress: string | null
}

export function systemActor(clientAddress: string | null): AuditActor {
  return {
    actorId: SYSTEM_AUDIT_ACTOR_ID,
    actorEmail: ENROLLMENT_AUDIT_ACTOR_EMAIL,
    ipAddress: clientAddress ? clientAddress.slice(0, MAX_ADDRESS_LENGTH) : null,
  }
}

export function adminActor(input: {
  readonly auditId: string
  readonly email: string | null
  readonly clientAddress: string
}): AuditActor {
  return {
    actorId: input.auditId,
    actorEmail: input.email,
    ipAddress: input.clientAddress.slice(0, MAX_ADDRESS_LENGTH),
  }
}

export function auditRow(input: {
  readonly tenantId: string
  readonly actor: AuditActor
  readonly action: UserKeyAuditAction
  readonly resource: "enrollment_user_key" | "enrollment_activation" | "tenant" | "user"
  readonly resourceId: string | null
  readonly details: Record<string, unknown>
}) {
  return {
    tenantId: input.tenantId,
    actorId: input.actor.actorId,
    actorEmail: input.actor.actorEmail,
    action: input.action,
    resource: input.resource,
    resourceId: input.resourceId,
    details: input.details,
    ipAddress: input.actor.ipAddress,
  }
}
