import type { IntegrationAccessKey } from "@vindcom/platform-core/schemas/integration-access-key"

export interface IntegrationKey {
  id: string
  label: string
  assignedUserId: string | null
  assignedUser: { id: string; email: string; displayName: string } | null
  roleIds: string[]
  allowedModelIds: string[]
  ipAllowlist: string[]
  expiresAt: string | null
  revoked: boolean
  rateLimitRpm: number | null
  createdByEmail: string | null
  createdAt: string
  rotatedAt?: string | null
  previousTokenExpiresAt?: string | null
  selfRotationEnabled?: boolean
  rotationIntervalHours?: number | null
  mcpServerNames?: string[]
  serviceAccountId?: string
  allowClientDeclaredTools?: boolean
  clientExecutionRules?: IntegrationAccessKey.ClientExecutionRules
  plantCanaryTokens?: boolean
}

export interface RoleOption {
  id: string
  name: string
}

export interface UserOption {
  id: string
  email: string
  displayName: string
}

export interface SelectableModelOption {
  ref: string
  modelId: string
  providerId: string
  allowedRoleIds: string[]
}
