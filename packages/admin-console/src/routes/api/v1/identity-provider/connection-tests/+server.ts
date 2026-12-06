import { z } from "zod"
import { requireRole } from "#lib/server/auth.ts"
import { requireIdentityProviderLicence } from "#lib/server/identity-provider-licence.ts"
import { parseBody, handleError } from "#lib/server/api-utils.ts"
import { loadEnterpriseOidcLogin } from "#lib/server/enterprise-loader.ts"
import { diagnoseIdpTestFailure } from "#lib/server/idp-connectivity-diagnosis.ts"
import { currentRequestId } from "#lib/server/request-correlation.ts"
import { logger } from "#lib/server/server-logger.ts"
import type { RequestHandler } from "./$types"

const testSchema = z
  .object({
    provider: z.enum(["entra", "google", "okta", "auth0", "keycloak", "oidc"]),
    adminClientId: z.string().min(1).max(256),
    tenantDirectoryId: z.string().max(256).optional(),
    domain: z.string().max(256).optional(),
    discoveryUrl: z.string().url().max(1024).optional().or(z.literal("")),
    scopes: z.string().max(512).optional(),
  })
  .strict()

export const POST: RequestHandler = async ({ request }) => {
  try {
    await requireRole(request, "manage_platform")
    await requireIdentityProviderLicence()
    const body = await parseBody(request, testSchema)

    const ssoEnv: Record<string, string | undefined> = {
      SSO_PROVIDER: body.provider,
      SSO_CLIENT_ID: body.adminClientId,
      SSO_TENANT_ID: body.tenantDirectoryId || undefined,
      SSO_DOMAIN: body.domain || undefined,
      SSO_DISCOVERY_URL: body.discoveryUrl || undefined,
      SSO_SCOPES: body.scopes || undefined,
    }

    try {
      const oidc = await loadEnterpriseOidcLogin()
      const config = await oidc.getAuthorizeConfig(ssoEnv)
      return Response.json({ data: { ok: true, authorizationEndpoint: config.authorizationEndpoint } })
    } catch (e) {
      const diagnosis = diagnoseIdpTestFailure(e)
      logger.warn("identity provider connectivity test failed", { code: diagnosis.code, error: e })
      const requestId = currentRequestId()
      return Response.json({ data: { ok: false, ...diagnosis, ...(requestId ? { requestId } : {}) } })
    }
  } catch (e) {
    return handleError(e)
  }
}
