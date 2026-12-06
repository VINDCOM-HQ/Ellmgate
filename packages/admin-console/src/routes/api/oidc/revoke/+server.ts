import { z } from "zod"
import { resolveAuthMode } from "#lib/server/auth-mode.ts"
import { auditAuthEvent } from "#lib/server/auth.ts"
import { isCommunityClient } from "#lib/server/community-client-policy.ts"
import { revokeRefreshTokenForClient } from "#lib/server/oidc-authz.ts"
import { OAUTH_NO_STORE, oauthErrorResponse } from "#lib/server/oauth-error-response.ts"
import { ChallengeRequest } from "#lib/server/authorization-challenge/challenge-request.ts"
import { LocalIssuerDiscovery } from "#lib/server/local-issuer-discovery.ts"
import type { RequestHandler } from "./$types"
import { CONSOLE_SUBJECT_SPACE } from "#lib/server/subject-space.ts"

const MAX_TOKEN_LENGTH = 4096
const AUDIT_REASON = "local.token_revoked"

const RevocationForm = z.object({
  token: z.string().min(1).max(MAX_TOKEN_LENGTH),
  client_id: z.string().max(256),
  token_type_hint: z.string().max(64).optional(),
})

function field(form: FormData, name: string): string | undefined {
  const value = form.get(name)
  return typeof value === "string" ? value : undefined
}

function revoked(): Response {
  return new Response(null, { status: 200, headers: OAUTH_NO_STORE })
}

async function revoke(form: FormData): Promise<Response> {
  const parsed = RevocationForm.safeParse({
    token: field(form, "token"),
    client_id: field(form, "client_id") ?? "",
    token_type_hint: field(form, "token_type_hint"),
  })
  if (!parsed.success) return oauthErrorResponse("invalid_request")
  if (!isCommunityClient(parsed.data.client_id)) return oauthErrorResponse("invalid_client")
  const grant = await revokeRefreshTokenForClient(parsed.data.token, parsed.data.client_id)
  if (grant) {
    await auditAuthEvent("logout", {
      tenantId: grant.tid,
      userId: grant.sub,
      subjectSpace: CONSOLE_SUBJECT_SPACE,
      path: LocalIssuerDiscovery.REVOCATION_PATH,
      reason: AUDIT_REASON,
    })
  }
  return revoked()
}

export const POST: RequestHandler = async ({ request }) => {
  try {
    if (resolveAuthMode() !== "local") return oauthErrorResponse("invalid_request", 404)
    if (!ChallengeRequest.isForm(request)) return oauthErrorResponse("invalid_request")
    const form = await request.formData().catch(() => null)
    if (!form) return oauthErrorResponse("invalid_request")
    return await revoke(form)
  } catch {
    return oauthErrorResponse("server_error", 500)
  }
}
