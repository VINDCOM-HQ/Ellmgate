import { EngineEnrollment } from "@vindcom/platform-core/enrollment/engine-enrollment"
import { tauriEnrollmentTransport, type EnrollmentInvoke } from "./engine-transport"

export type DesktopEnrollmentDeps = {
  readonly invoke: EnrollmentInvoke
}

export type DesktopEnrollment = {
  readonly status: () => Promise<EngineEnrollment.Result<EngineEnrollment.Status>>
}

export function createDesktopEnrollment(deps: DesktopEnrollmentDeps): DesktopEnrollment {
  const client = EngineEnrollment.client(tauriEnrollmentTransport(deps.invoke))
  return { status: client.status }
}
