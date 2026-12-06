import { z } from "zod"
import { requireRole, validateCsrf } from "#lib/server/auth.ts"
import { handleError, parseBody } from "#lib/server/api-utils.ts"
import { resolveCataloguePricing } from "#lib/server/model-pricing-resolution.ts"
import type { RequestHandler } from "./$types"

const resolutionSchema = z.strictObject({
  providerId: z.string().trim().min(1).max(128),
  modelId: z.string().trim().min(1).max(255),
})

const NO_STORE = { "Cache-Control": "no-store" }

export const POST: RequestHandler = async ({ request }) => {
  try {
    const auth = await requireRole(request, "manage_ai")
    if (auth.session) {
      validateCsrf(request, auth.session)
    }
    const body = await parseBody(request, resolutionSchema)
    const data = await resolveCataloguePricing(body)
    return Response.json({ data }, { headers: NO_STORE })
  } catch (error) {
    return handleError(error)
  }
}
