export const ENCRYPTION_KEYS_COPY = {
  forbiddenTitle: "Administrator access required",
  forbiddenBody: "Only administrators can view or rotate encryption keys.",
  providerTitle: "Key provider",
  providerHelp:
    "Holds the key-encryption key that wraps the data key. Without it no stored secret can be decrypted, so back it up apart from the database.",
  providerChange: "Set with the KEY_PROVIDER environment variable.",
  dataKeyTitle: "Tenant data key",
  dataKeyHelp: "Encrypts this tenant's stored secrets and is kept only in wrapped form.",
  noDataKey: "No data key yet. One is created when the first secret is stored.",
  rotateTitle: "Rotate data key",
  rotateHelp:
    "New secrets use a new key version at once, and a background job moves stored secrets to it. Secrets stay readable throughout and clients need no changes.",
  rotateWarning: "Rotate on your crypto period, or at once if you suspect the key is compromised.",
  rotateAudited: "Every rotation is recorded in the Audit Trail.",
  rotateConfirm: "Start the rotation? Stored secrets move to the new key version in the background.",
  readOnly: "Read only. Rotating the data key needs the Manage the platform permission.",
  rotationRunning: "A rotation is in progress. You can start another once it finishes.",
  nothingToRotate: "No data key to rotate yet.",
  auditNote: "Start, progress, completion and cancellation are recorded in the Audit Trail.",
} as const

export function cancelRotationWarning(fromVersion: number, toVersion: number): string {
  return `Cancelling keeps key version ${fromVersion} active. Secrets already moved to key version ${toVersion} stay readable, and the next rotation moves them on.`
}

export const KEY_PROVIDER_LABELS: Readonly<Record<string, string>> = {
  builtin: "Built-in (local ENCRYPTION_KEY)",
  "aws-kms": "AWS KMS",
  "azure-kv": "Azure Key Vault",
  vault: "HashiCorp Vault",
  onepassword: "1Password",
  bitwarden: "Bitwarden Secrets Manager",
}

export function keyProviderLabel(key: string | null): string {
  if (!key) return "Unknown"
  return KEY_PROVIDER_LABELS[key] ?? key
}
