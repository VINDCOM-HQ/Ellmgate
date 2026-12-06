import { EnrollmentTarget } from "@vindcom/platform-core/enrollment/enrollment-target"
import type { EnrollmentToken } from "@vindcom/platform-core/schemas/enrollment-token"

export type DeploymentIdentityField = "deploymentFingerprint" | "deploymentId" | "pinnedKey"

export type DeploymentIdentityRow = {
  readonly field: DeploymentIdentityField
  readonly label: string
  readonly hint: string
  readonly value: string
  readonly display: string
}

export function deploymentIdentityRows(identity: EnrollmentToken.DeploymentIdentity): readonly DeploymentIdentityRow[] {
  return [
    {
      field: "deploymentFingerprint",
      label: "Deployment fingerprint",
      hint: "Compare it with the fingerprint the device shows before it saves an enrolment",
      value: identity.deploymentFingerprint,
      display: EnrollmentTarget.formatFingerprint(identity.deploymentFingerprint) ?? identity.deploymentFingerprint,
    },
    {
      field: "deploymentId",
      label: "Deployment ID",
      hint: "MDM machine policy value ExpectedDeploymentId",
      value: identity.deploymentId,
      display: identity.deploymentId,
    },
    {
      field: "pinnedKey",
      label: "Configuration-signing key",
      hint: "MDM machine policy PinnedKeys entry, in the form kid:publicKey; changes when the key is rotated",
      value: identity.pinnedKey,
      display: identity.pinnedKey,
    },
  ]
}
