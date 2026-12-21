import { IntegrationAccessKey } from "@vindcom/platform-core/schemas/integration-access-key"

export type IntegrationKeyForm = {
  label: string
  assignedUserId: string
  roleIds: string[]
  modelAccess: "selected" | "all"
  allowedModels: string
  ipAllowlist: string
  expiresInHours: number | null
  rateLimitRpm: number | null
  selfRotationEnabled?: boolean
  rotationIntervalHours?: number | null
  mcpServerNames?: string[]
  allowClientDeclaredTools?: boolean
  clientExecutionRules?: IntegrationAccessKey.ClientExecutionRules
  plantCanaryTokens?: boolean
}

function entries(value: string): string[] {
  return [
    ...new Set(
      value
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean),
    ),
  ]
}

export function integrationKeyFormPayload(form: IntegrationKeyForm, editing: boolean, expiryChanged: boolean) {
  const allowedModelIds = form.modelAccess === "all" ? [] : entries(form.allowedModels)
  if (form.modelAccess === "selected" && allowedModelIds.length === 0) {
    throw new Error("Select at least one model or explicitly allow all role-visible models")
  }
  const payload = {
    label: form.label.trim(),
    ...(form.assignedUserId.startsWith("service:")
      ? editing ? {} : { serviceAccountId: form.assignedUserId.slice(8) }
      : form.assignedUserId ? { assignedUserId: form.assignedUserId } : {}),
    roleIds: [...new Set(form.roleIds)],
    allowedModelIds,
    ipAllowlist: entries(form.ipAllowlist),
    rateLimitRpm: form.rateLimitRpm,
    selfRotationEnabled: form.selfRotationEnabled ?? false,
    rotationIntervalHours: form.selfRotationEnabled ? (form.rotationIntervalHours ?? null) : null,
    mcpServerNames: [...new Set(form.mcpServerNames ?? [])],
    allowClientDeclaredTools: form.allowClientDeclaredTools ?? true,
    clientExecutionRules: form.clientExecutionRules,
    ...(form.plantCanaryTokens === undefined ? {} : { plantCanaryTokens: form.plantCanaryTokens }),
    ...(!editing || expiryChanged ? { expiresInHours: form.expiresInHours } : {}),
  }
  return editing ? IntegrationAccessKey.Update.parse(payload) : IntegrationAccessKey.Create.parse(payload)
}
