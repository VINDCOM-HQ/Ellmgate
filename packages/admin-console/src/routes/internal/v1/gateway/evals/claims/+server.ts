import { requireGatewayService } from "#lib/server/gateway-auth.ts"
import { requireDeploymentLicenseFeature } from "#lib/server/edition-gates.ts"
import { handleError } from "#lib/server/api-utils.ts"
import { requireEvaluations } from "#lib/server/enterprise/loaders/evaluations.ts"
import type { RequestHandler } from "./$types"

export const POST: RequestHandler = async ({ request }) => {
  try {
    requireGatewayService(request)
    await requireDeploymentLicenseFeature("evaluations")
    const evaluations = await requireEvaluations()
    return await evaluations.gateway.claims(request)
  } catch (e) {
    return handleError(e)
  }
}
