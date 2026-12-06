import { resolveAuthMode } from "#lib/server/auth-mode.ts"
import { getPublicJwks } from "#lib/server/local-issuer.ts"
import type { RequestHandler } from "./$types"
import { apiErrorResponse } from "#lib/server/api-utils.ts"

export const GET: RequestHandler = async () => {
  if (resolveAuthMode() !== "local") {
    return apiErrorResponse({
      status: 404,
      code: "local_issuer_disabled",
      message: "The local identity provider is not enabled",
    })
  }
  const jwks = await getPublicJwks()
  return Response.json(jwks, { headers: { "Cache-Control": "public, max-age=300" } })
}
