import { resolveAuthMode } from "./auth-mode"
import { apiErrorResponse } from "./api-utils"
import { LocalIssuerDiscovery } from "./local-issuer-discovery"
import { env } from "#runtime-env"

function disabled(): Response {
  return apiErrorResponse({
    status: 404,
    code: "local_issuer_disabled",
    message: "The local identity provider is not enabled",
  })
}

export function discoveryResponse(requestedIssuerPath: string | null): Response {
  if (resolveAuthMode() !== "local") return disabled()
  const issuer = env().ADMIN_CONSOLE_URL
  if (requestedIssuerPath !== null && !LocalIssuerDiscovery.servesIssuerPath(issuer, requestedIssuerPath)) {
    return apiErrorResponse({ status: 404, code: "not_found", message: "Not found" })
  }
  return Response.json(LocalIssuerDiscovery.document(issuer), {
    headers: { "Cache-Control": LocalIssuerDiscovery.CACHE_CONTROL, "Access-Control-Allow-Origin": "*" },
  })
}
