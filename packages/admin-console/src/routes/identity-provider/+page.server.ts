import { requireRole } from "#lib/server/auth.ts"
import { IdentityProviderStore } from "#lib/server/identity-provider-store.ts"
import type { PageServerLoad } from "./$types"

async function savedForAdministrator(request: Request): Promise<boolean> {
  try {
    await requireRole(request, ["manage_platform", "view_configuration"])
    return await IdentityProviderStore.isSaved()
  } catch {
    return false
  }
}

export const load: PageServerLoad = async ({ request }) => {
  return { identityProviderSaved: await savedForAdministrator(request) }
}
