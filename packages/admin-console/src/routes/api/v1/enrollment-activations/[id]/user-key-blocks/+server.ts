import { z } from "zod"
import { EnrollmentUserKeyAdmin } from "@vindcom/platform-core/schemas/enrollment-user-key-admin"
import { requireRole } from "#lib/server/auth.ts"
import { ApiError, handleError, parseInput } from "#lib/server/api-utils.ts"
import { userKeyBlockPage } from "#lib/server/enrollment/user-key-pages.ts"
import { pageResponse } from "#lib/server/paginate.ts"
import type { RequestHandler } from "./$types"

const ActivationId = z.string().uuid()

export const GET: RequestHandler = async ({ request, params, url }) => {
  try {
    const auth = await requireRole(request, ["manage_devices", "view_configuration"])
    const id = parseInput(ActivationId, params.id)
    const query = parseInput(EnrollmentUserKeyAdmin.BlockQuery, Object.fromEntries(url.searchParams))
    const page = await userKeyBlockPage(auth.tenantId, id, query)
    if (!page) throw new ApiError(404, "Activation not found")
    return pageResponse(page)
  } catch (e) {
    return handleError(e)
  }
}
