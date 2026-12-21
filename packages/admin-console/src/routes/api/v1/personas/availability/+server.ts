import { requireRole } from "#lib/server/auth.ts"
import { handleError } from "#lib/server/api-utils.ts"
import { PersonaAvailabilityStore } from "#lib/server/persona-availability-store.ts"
import type { RequestHandler } from "./$types"

export const GET: RequestHandler = async ({ request }) => {
  try {
    const auth = await requireRole(request, ["manage_ai", "view_configuration"])
    const stored = await PersonaAvailabilityStore.byName(auth.tenantId)
    const data = [...stored.entries()]
      .map(([name, availability]) => ({ name, availability }))
      .sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0))
    return Response.json({ data })
  } catch (e) {
    return handleError(e)
  }
}
