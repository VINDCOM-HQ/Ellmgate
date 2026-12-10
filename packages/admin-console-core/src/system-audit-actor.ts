export const SYSTEM_AUDIT_ACTOR_ID = "00000000-0000-0000-0000-000000000000"

export const SystemAuditSubject = {
  GATEWAY: "gateway-service",
  DISASTER_RECOVERY: "disaster-recovery",
  OBSERVABILITY_RETENTION: "observability-retention",
  EVAL_RETENTION: "eval-retention",
  AUTH_FAILURE_SAMPLING: "auth-failure-sampling",
  CANARY_ROTATION: "canary-rotation",
  CANARY_NOTIFICATIONS: "canary-notifications",
  SHADOW_AI_ALERTS: "shadow-ai-alerts",
  SHADOW_AI_DEVICE_AGENTS: "shadow-ai-device-agents",
} as const

export type SystemAuditSubject = (typeof SystemAuditSubject)[keyof typeof SystemAuditSubject]

export type SystemAuditActor = {
  readonly actorId: typeof SYSTEM_AUDIT_ACTOR_ID
  readonly subject: SystemAuditSubject
}

export function systemAuditActor(subject: SystemAuditSubject): SystemAuditActor {
  return { actorId: SYSTEM_AUDIT_ACTOR_ID, subject }
}

export function systemAuditDetails(
  subject: SystemAuditSubject,
  details: Readonly<Record<string, unknown>> = {},
): Record<string, unknown> {
  return { ...details, subject }
}
