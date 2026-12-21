import { guardPageLoad } from "#lib/server/page-auth.ts"
import { requireRole } from "#lib/server/auth.ts"
import type { PageServerLoad } from "./$types"

export const load: PageServerLoad = async ({ request, url }) => {
  await guardPageLoad(url, () => requireRole(request, "manage_security"))
  return {}
}
