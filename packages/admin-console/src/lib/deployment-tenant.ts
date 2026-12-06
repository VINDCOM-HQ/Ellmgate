export type DeploymentTenantAdmission = "adopt" | "reuse" | "refuse"

function normalisedDirectoryId(value: string): string {
  return value.trim().toLowerCase()
}

export function deploymentTenantAdmission(params: {
  adoptedDirectoryId: string | null
  presentedDirectoryId: string
}): DeploymentTenantAdmission {
  const presented = normalisedDirectoryId(params.presentedDirectoryId)
  if (!presented) {
    return "refuse"
  }
  const adopted = params.adoptedDirectoryId ? normalisedDirectoryId(params.adoptedDirectoryId) : ""
  if (!adopted) {
    return "adopt"
  }
  return adopted === presented ? "reuse" : "refuse"
}
