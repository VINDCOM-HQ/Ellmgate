import type { AuthContext } from "#lib/server/auth.ts"
import { accountSuspendedError, isSuspended } from "#lib/server/account-suspension.ts"
import { findAgentCallerUser, type AgentCallerUser } from "#lib/server/agent-caller.ts"
import { requireAgentAuth } from "#lib/server/enrollment/definitive-refusal.ts"
import { enrollmentGate, type GatePurpose, type GateResult } from "#lib/server/enrollment/request-gate.ts"

export type DeviceEnrollment = Extract<GateResult, { kind: "continue" }>

export type DeviceCaller = {
  readonly kind: "continue"
  readonly auth: AuthContext
  readonly user: AgentCallerUser | undefined
  readonly suspended: boolean
  readonly enrollment: DeviceEnrollment
}

export type DeviceCallerResult = DeviceCaller | { readonly kind: "respond"; readonly response: Response }

export type SuspendedCallerHandling = "refuse" | "report"

const UNGATED: DeviceEnrollment = { kind: "continue", activation: null, userKey: null, responseHeaders: {} }

export async function requireDeviceCaller(
  request: Request,
  purpose: GatePurpose,
  suspendedCallers: SuspendedCallerHandling = "refuse",
): Promise<DeviceCallerResult> {
  const auth = await requireAgentAuth(request, purpose)
  const user = await findAgentCallerUser(auth.tenantId, auth.userId, auth.subjectSpace)
  const suspended = isSuspended(user)
  if (suspended && suspendedCallers === "refuse") throw accountSuspendedError()
  if (suspended) return { kind: "continue", auth, user, suspended, enrollment: UNGATED }
  const enrollment = await enrollmentGate(request, purpose, auth)
  if (enrollment.kind === "respond") return enrollment
  return { kind: "continue", auth, user, suspended, enrollment }
}

export function withEnrollmentHeaders(response: Response, enrollment: DeviceEnrollment): Response {
  const entries = Object.entries(enrollment.responseHeaders)
  if (entries.length === 0) return response
  const headers = new Headers(response.headers)
  for (const [name, value] of entries) headers.set(name, value)
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers })
}
