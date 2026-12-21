import { requireIdentityProviderLicence } from "#lib/server/identity-provider-licence.ts"
import {
  roleChangeNeedsIdentityProviderGroups,
  type RoleGroupScopeChange,
} from "#lib/server/role-applicability-validation.ts"

export async function requireLicenceForRoleGroups(change: RoleGroupScopeChange): Promise<void> {
  if (roleChangeNeedsIdentityProviderGroups(change)) await requireIdentityProviderLicence()
}
