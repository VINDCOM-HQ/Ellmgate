import { canManage } from "./access-permissions"
import type { AgentFleetStatus } from "./utils/agent-fleet-status"

export type AgentRegistrationAction = "revoke" | "restore" | "clean_up"

export interface ActionableRegistration {
  readonly agentType: string
  readonly revokedAt: string | null
}

type PermissionFlags = Readonly<Record<string, boolean>> | undefined

export function canCleanUpOfflineRegistrations(flags: PermissionFlags): boolean {
  return canManage(flags ?? {}, "devices")
}

export function agentRegistrationActions(
  registration: ActionableRegistration,
  status: AgentFleetStatus,
  flags: PermissionFlags,
): readonly AgentRegistrationAction[] {
  if (registration.agentType === "integration" || !canManage(flags ?? {}, "devices")) return []
  if (registration.revokedAt) return ["restore"]
  return status === "online" ? ["revoke"] : ["revoke", "clean_up"]
}
