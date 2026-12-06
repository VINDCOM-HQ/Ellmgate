import { requireRole } from "#lib/server/auth.ts"
import { handleError } from "#lib/server/api-utils.ts"
import { resolveAuthMode } from "#lib/server/auth-mode.ts"
import { SessionAssurance } from "#lib/session-assurance.ts"
import { AgentSessionAssurance } from "#lib/server/agent-session-assurance.ts"
import { IdentityProviderIssuer } from "#lib/server/identity-provider-issuer.ts"
import type { RequestHandler } from "./$types"

const NO_STORE = { "Cache-Control": "no-store" }

export const GET: RequestHandler = async ({ request }) => {
  try {
    const auth = await requireRole(request, ["manage_platform", "view_configuration"])
    const local = resolveAuthMode() === "local"
    const provider = local ? "local" : (auth.session?.idpType ?? "oidc")
    const recorded = local
      ? { level: "idp_auth_time" as const, observed: true, pinned: false, pendingDowngrade: null }
      : await AgentSessionAssurance.status(auth.tenantId, await IdentityProviderIssuer.current())
    const assurance: SessionAssurance.Level =
      recorded.level === "unknown" ? SessionAssurance.fromIdToken(auth.session?.idpToken) : recorded.level
    return Response.json(
      {
        data: {
          assurance,
          provider,
          observed: recorded.observed,
          pinned: recorded.pinned,
          pendingDowngrade: recorded.pendingDowngrade,
          guidance: SessionAssurance.guidance(provider),
        },
      },
      { headers: NO_STORE },
    )
  } catch (e) {
    return handleError(e)
  }
}
