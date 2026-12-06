import { EngineEnrollment } from "@vindcom/platform-core/enrollment/engine-enrollment"
import type { EngineReply, EnrollmentRequest } from "../bindings"

export type EnrollmentInvoke = (request: EnrollmentRequest) => Promise<EngineReply>

function flowIdOf(path: string): string {
  const segment = path.slice(EngineEnrollment.AUTHORIZATIONS_PATH.length + 1).split("/")[0] ?? ""
  return decodeURIComponent(segment)
}

function startRequest(body: EngineEnrollment.StartRequest): EnrollmentRequest {
  if ("link" in body) return { kind: "prepare_link", link: body.link }
  return { kind: "prepare_token", consoleUrl: body.consoleUrl, token: body.token }
}

export function toTauriRequest(request: EngineEnrollment.Request): EnrollmentRequest {
  if (request.operationId === "getDeviceEnrollment") return { kind: "status" }
  if (request.operationId === "removeDeviceEnrollment") return { kind: "unenroll", scope: request.query.scope }
  if (request.operationId === "startDeviceEnrollment") return startRequest(request.body)
  if (request.operationId === "completeDeviceEnrollment") return { kind: "confirm", pendingId: flowIdOf(request.path) }
  return { kind: "cancel", pendingId: flowIdOf(request.path) }
}

export function tauriEnrollmentTransport(invoke: EnrollmentInvoke): EngineEnrollment.Transport {
  return async (request) => invoke(toTauriRequest(request))
}
