import { timingSafeEqual } from "node:crypto"
import { presentedBearer } from "./bearer"
import { ApiError } from "./api-utils"
import { env } from "#runtime-env"
import { serviceCredentialRejected } from "#lib/server/principal-refusals.ts"

export function requireHiveMindService(request: Request): void {
  const configuredToken = env().HIVEMIND_SERVICE_TOKEN
  if (!configuredToken) {
    throw new ApiError(503, "hivemind service integration not configured")
  }

  const presented = presentedBearer(request)
  if (!presented) {
    throw serviceCredentialRejected()
  }

  const a = Buffer.from(presented)
  const b = Buffer.from(configuredToken)
  const sameLen = a.length === b.length
  const equal = sameLen && timingSafeEqual(a, b)
  if (!equal) {
    throw serviceCredentialRejected()
  }
}
