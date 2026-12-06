import { IDENTITY_ENV_VAR_NAMES } from "./identity-provider-env-rules"

export function clearIdentityEnvVarsNotAssignedInFiles(
  merged: Record<string, string | undefined>,
  assignedKeys: Set<string>,
): Record<string, string | undefined> {
  const out = { ...merged }
  for (const k of IDENTITY_ENV_VAR_NAMES) {
    if (!assignedKeys.has(k)) {
      out[k] = undefined
    }
  }
  return out
}
