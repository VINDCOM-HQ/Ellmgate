import type { EnrollmentProtocol } from "@vindcom/platform-core/enrollment/protocol"
import { licenseFeatureRequired } from "@vindcom/platform-core/http/license-refusal"
import { logger } from "#lib/server/server-logger.ts"
import { checkDeviceProof, type DeviceActivation, type DeviceProofDeps, type DeviceProofOutcome } from "./device-proof"
import { deviceProofFailedResponse, deviceProofUnavailableResponse } from "./enforcement"
import { allowEnrollmentRequest, trustedClientAddress } from "./rate-limits"
import { rateLimitedResponse } from "./http"

export const DEVICE_AGENT_LICENSE_MESSAGE =
  "The Shadow AI device agent requires an Enterprise licence with the Shadow AI feature"

export type DeviceAgentCallerDeps = {
  readonly proof: () => DeviceProofDeps
  readonly allow: typeof allowEnrollmentRequest
  readonly licensed: (tenantId: string) => Promise<boolean>
}

export type DeviceAgentCaller =
  | { readonly kind: "respond"; readonly response: Response }
  | {
      readonly kind: "machine"
      readonly activation: DeviceActivation
      readonly proof: EnrollmentProtocol.DeviceProof
    }

export async function allowDeviceAgentAddress(deps: DeviceAgentCallerDeps, request: Request): Promise<boolean> {
  return deps.allow("device-agent", { address: trustedClientAddress(request) })
}

function refusalOf(outcome: DeviceProofOutcome): string | null {
  if (outcome.kind === "absent") return "absent"
  if (outcome.kind === "invalid") return outcome.reason
  if (outcome.kind !== "verified") return "unavailable"
  if (outcome.activation.scope !== "machine") return "not_machine"
  if (outcome.activation.status !== "active") return "not_active"
  return null
}

export async function requireDeviceAgent(
  deps: DeviceAgentCallerDeps,
  request: Request,
  purpose: EnrollmentProtocol.DeviceProofPurpose,
): Promise<DeviceAgentCaller> {
  const outcome = await checkDeviceProof(deps.proof(), request.headers, purpose)
  if (outcome.kind === "unavailable") return { kind: "respond", response: deviceProofUnavailableResponse() }
  const refusal = refusalOf(outcome)
  if (refusal !== null || outcome.kind !== "verified") {
    logger.warn("device agent request refused", { purpose, reason: refusal ?? "absent" })
    return { kind: "respond", response: deviceProofFailedResponse() }
  }
  if (!(await deps.allow("device-agent", { subject: outcome.activation.id, global: true }))) {
    return { kind: "respond", response: rateLimitedResponse() }
  }
  if (!(await deps.licensed(outcome.activation.tenantId))) {
    throw licenseFeatureRequired(DEVICE_AGENT_LICENSE_MESSAGE, "shadowAi")
  }
  return { kind: "machine", activation: outcome.activation, proof: outcome.proof }
}
