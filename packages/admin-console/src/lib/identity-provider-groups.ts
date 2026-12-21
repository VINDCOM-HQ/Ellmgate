import { z } from "zod"
import { isFeatureLicensed, toFeatureAccess } from "./license-feature-ui"

export const IDENTITY_PROVIDER_GROUPS_ACCESS = ["unavailable", "unconfigured", "available"] as const
export type IdentityProviderGroupsAccess = (typeof IDENTITY_PROVIDER_GROUPS_ACCESS)[number]

export const IDENTITY_PROVIDER_NOT_CONFIGURED_NOTE = "Configure an identity provider first."

const LayoutDataSchema = z.object({
  licenseFeatureAccess: z.record(z.string(), z.unknown()).nullish(),
  ssoConfigured: z.unknown().optional(),
})

type LayoutData = z.infer<typeof LayoutDataSchema>

const EMPTY_LAYOUT_DATA: LayoutData = { licenseFeatureAccess: null, ssoConfigured: false }

function layoutDataOf(data: unknown): LayoutData {
  const parsed = LayoutDataSchema.safeParse(data)
  return parsed.success ? parsed.data : EMPTY_LAYOUT_DATA
}

export function identityProviderGroupsAvailable(data: unknown): boolean {
  const oidcSso = layoutDataOf(data).licenseFeatureAccess?.oidcSso
  return isFeatureLicensed(toFeatureAccess(oidcSso, "needs_enterprise"))
}

export function identityProviderGroupsAccess(data: unknown): IdentityProviderGroupsAccess {
  if (!identityProviderGroupsAvailable(data)) return "unavailable"
  return layoutDataOf(data).ssoConfigured === true ? "available" : "unconfigured"
}
