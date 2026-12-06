import { env } from "#runtime-env"
import { requireGatewayService } from "#lib/server/gateway-auth.ts"
import { handleError } from "#lib/server/api-utils.ts"
import { validationError } from "@vindcom/platform-core/http/api-error"
import { IdentityProviderStore } from "#lib/server/identity-provider-store.ts"
import { getPublicJwks } from "#lib/server/local-issuer.ts"
import { ConsoleAssertionKeys } from "#lib/server/console-assertion-keys.ts"
import { buildTrustedIssuers } from "#lib/server/gateway-trusted-issuers.ts"
import { readGatewayDevicePolicy } from "#lib/server/gateway-device-policy-source.ts"
import { resolveConfiguredIntegrationTenantId } from "#lib/server/integration-access-key.ts"
import { recordGatewayPoller } from "#lib/server/enrollment/gateway-pollers.ts"
import { readDeploymentSessionPolicy } from "#lib/server/gateway-session-policy.ts"
import { loadGatewayLogging } from "#lib/server/logging-settings.ts"
import { logger } from "#lib/server/server-logger.ts"
import { signGatewayTrustDocument } from "#lib/server/gateway-trust-signature.ts"
import { ConfigSignature } from "@vindcom/platform-core/security/config-signature"
import type { RequestHandler } from "./$types"

export const GET: RequestHandler = async ({ request, url }) => {
  try {
    requireGatewayService(request)
    const [unexpected] = url.searchParams.keys()
    if (unexpected !== undefined) throw validationError(unexpected, "Unknown query parameter")
    await recordGatewayPoller(request)

    const [identityProvider, localJwks, tenantId] = await Promise.all([
      IdentityProviderStore.readForGateway(),
      getPublicJwks(),
      resolveConfiguredIntegrationTenantId(),
    ])
    const [devicePolicy, consoleAssertionKeys, sessionPolicy, logging] = await Promise.all([
      readGatewayDevicePolicy(tenantId, identityProvider),
      ConsoleAssertionKeys.publish(tenantId),
      readDeploymentSessionPolicy(identityProvider),
      loadGatewayLogging(tenantId),
    ])

    const body = buildTrustedIssuers({
      localIssuer: env().ADMIN_CONSOLE_URL,
      localJwks,
      consoleAssertionKeys,
      identityProvider,
      absoluteTimeoutHours: sessionPolicy.absoluteTimeoutHours,
      idpSuppliesAuthTime: sessionPolicy.idpSuppliesAuthTime,
      devicePolicy,
      logging,
      warn: (message, fields) => logger.warn(message, fields),
    })

    const rawBody = JSON.stringify(body)
    const signature = await signGatewayTrustDocument({ rawBody, version: body.revision })
    return new Response(rawBody, {
      headers: {
        "content-type": "application/json",
        "cache-control": "no-store",
        [ConfigSignature.SIGNATURE_HEADER]: signature,
      },
    })
  } catch (e) {
    return handleError(e)
  }
}
