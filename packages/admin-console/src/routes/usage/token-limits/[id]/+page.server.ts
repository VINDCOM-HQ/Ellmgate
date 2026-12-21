import { guardPageLoad } from "#lib/server/page-auth.ts"
import { requireAnyPermission } from "#lib/server/department-auth.ts"
import { USAGE_VIEW_PERMISSIONS } from "#lib/access-permissions.ts"
import type { PageServerLoad } from "./$types"

export const load: PageServerLoad = async ({ request, url }) => {
  await guardPageLoad(url, () => requireAnyPermission(request, USAGE_VIEW_PERMISSIONS))
  return {}
}
