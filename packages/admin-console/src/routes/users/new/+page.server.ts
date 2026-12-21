import { error } from "@sveltejs/kit"
import { guardPageLoad } from "#lib/server/page-auth.ts"
import { requireRole } from "#lib/server/auth.ts"
import { resolveAuthMode } from "#lib/server/auth-mode.ts"
import type { PageServerLoad } from "./$types"

export const load: PageServerLoad = async ({ request, url }) => {
  await guardPageLoad(url, () => requireRole(request, "manage_users"))
  if (resolveAuthMode() !== "local") error(403, "Local member accounts are turned off")
  return {}
}
