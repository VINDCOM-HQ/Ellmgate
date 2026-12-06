import type { InternalRoute } from "@vindcom/platform-core/internal-api/route"
import { createHash, timingSafeEqual } from "node:crypto"
import { ApiError } from "./api-utils"
import { env } from "#runtime-env"
import { presentedBearer } from "./bearer"
import { serviceCredentialRejected } from "#lib/server/principal-refusals.ts"

export { presentedBearer }

export type GatewayServiceTarget = InternalRoute.ServiceTarget

function sameToken(presented: string, configured: string): boolean {
  const presentedDigest = createHash("sha256").update(presented).digest()
  const configuredDigest = createHash("sha256").update(configured).digest()
  return timingSafeEqual(presentedDigest, configuredDigest)
}

function configuredInboundToken(): string | undefined {
  try {
    return env().GATEWAY_TO_CONSOLE_TOKEN
  } catch {
    return undefined
  }
}

export function presentsGatewayServiceToken(request: Request): boolean {
  const configured = configuredInboundToken()
  const presented = presentedBearer(request)
  return Boolean(configured) && presented !== null && sameToken(presented, configured ?? "")
}

export function requireGatewayService(request: Request): void {
  const configuredToken = env().GATEWAY_TO_CONSOLE_TOKEN
  if (!configuredToken) {
    throw new ApiError(503, "gateway service integration not configured")
  }
  const presented = presentedBearer(request)
  if (presented === null) {
    throw serviceCredentialRejected()
  }
  if (!sameToken(presented, configuredToken)) {
    throw serviceCredentialRejected()
  }
}

export function gatewayServiceTarget(): GatewayServiceTarget {
  const settings = env()
  const baseUrl = settings.GATEWAY_URL
  const token = settings.CONSOLE_TO_GATEWAY_TOKEN?.trim() ?? ""
  if (!baseUrl && !token) return { status: "not_configured" }
  if (!baseUrl || !token) return { status: "misconfigured" }
  return { status: "configured", baseUrl, authorization: `Bearer ${token}` }
}
