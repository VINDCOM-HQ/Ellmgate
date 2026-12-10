import { EngineEnrollment } from "@vindcom/platform-core/enrollment/engine-enrollment"
import type { EngineReply, EnrollmentRequest } from "../bindings"

export type EnrollmentInvoke = (request: EnrollmentRequest) => Promise<EngineReply>

const NOT_OFFERED: EngineEnrollment.Reply = { kind: "unexpected" }

export function toTauriRequest(request: EngineEnrollment.Request): EnrollmentRequest | null {
  return request.operationId === "getDeviceEnrollment" ? { kind: "status" } : null
}

export function tauriEnrollmentTransport(invoke: EnrollmentInvoke): EngineEnrollment.Transport {
  return async (request) => {
    const tauriRequest = toTauriRequest(request)
    return tauriRequest ? invoke(tauriRequest) : NOT_OFFERED
  }
}
