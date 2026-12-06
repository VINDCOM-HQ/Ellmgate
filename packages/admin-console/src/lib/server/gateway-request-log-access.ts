import type { GatewayRequestLogConsoleModule } from "@vindcom/platform-core/enterprise-contracts/gateway-request-log"
import { ApiError } from "#lib/server/api-utils.ts"
import { loadGatewayRequestLog } from "#lib/server/enterprise-loader.ts"
import { featureAccessMessage, getEffectiveLicenseContext, getFeatureAccess } from "#lib/server/license-features.ts"
import { licenseFeatureDetails } from "@vindcom/platform-core/http/license-refusal"

export const GATEWAY_REQUEST_LOG_FEATURE = "gatewayRequestLog" as const

export const GATEWAY_REQUEST_LOG_LICENCE_CODE = "license_required"

export class GatewayRequestLogLicenceRequired extends ApiError {
  constructor(message: string) {
    super(403, message, GATEWAY_REQUEST_LOG_LICENCE_CODE, {
      details: licenseFeatureDetails(GATEWAY_REQUEST_LOG_FEATURE),
    })
    this.name = "GatewayRequestLogLicenceRequired"
  }
}

export async function requireGatewayRequestLog(tenantId: string): Promise<GatewayRequestLogConsoleModule> {
  const license = await getEffectiveLicenseContext(tenantId)
  const message = featureAccessMessage(getFeatureAccess(license, GATEWAY_REQUEST_LOG_FEATURE))
  if (message) throw new GatewayRequestLogLicenceRequired(message)
  return loadGatewayRequestLog()
}
