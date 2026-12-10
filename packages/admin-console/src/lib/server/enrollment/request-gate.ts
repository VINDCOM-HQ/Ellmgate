import { nowMs } from "@vindcom/admin-console-core/clock"
import { UserKeyHeaders } from "@vindcom/platform-core/enrollment/user-key-headers"
import { UserKeyProtocol } from "@vindcom/platform-core/enrollment/user-key-protocol"
import type { EnrollmentProtocol } from "@vindcom/platform-core/enrollment/protocol"
import { db } from "#db"
import { auditTrailTable } from "#schema"
import { logger } from "#lib/server/server-logger.ts"
import { deviceProofDeps } from "./activation-store"
import { issueDeviceCert } from "./device-cert"
import { enforceDeviceEnrollment, type EnforcementResult } from "./enforcement"
import {
  certificateSubject,
  certifiedKeyFor,
  enrolledDeviceRefusal,
  RefusalSampler,
  type EnrolledDeviceRefusal,
} from "./enrolled-device"
import { findAgentCallerUser } from "#lib/server/agent-caller.ts"
import { trustedClientAddress } from "./rate-limits"
import { signRevocation } from "./signing"
import { bearerHashOf } from "./bearer-hash"
import { auditRow, systemActor } from "./user-key-audit"
import { fixedErrorResponse } from "./user-key-http"
import { loadUserKeyPolicy, type UserKeyPolicy } from "./user-key-policy"
import { loadUserKeySigner } from "./user-key-signing"
import { userKeyProofDeps } from "./user-key-store"
import { signAuditRow } from "#lib/server/audit-signing.ts"
import type { SubjectSpace } from "#lib/server/subject-space.ts"

export type GatePurpose = Exclude<
  EnrollmentProtocol.DeviceProofPurpose,
  "unenroll" | "attest" | "relinquish" | "register" | "agent_heartbeat" | "agent_policy" | "agent_inventory"
>

export type GateCaller = {
  readonly tenantId: string
  readonly userId: string
  readonly subjectSpace?: SubjectSpace
}

export type GateResult =
  | Extract<EnforcementResult, { kind: "respond" }>
  | (Extract<EnforcementResult, { kind: "continue" }> & { readonly responseHeaders: Readonly<Record<string, string>> })

type ActiveMode = "report" | "enforce"

const REFUSAL_SAMPLE_WINDOW_MS = 10 * 60_000
const SAMPLERS: Readonly<Record<ActiveMode, RefusalSampler>> = {
  report: new RefusalSampler(REFUSAL_SAMPLE_WINDOW_MS),
  enforce: new RefusalSampler(REFUSAL_SAMPLE_WINDOW_MS),
}
const AUDIT_ACTIONS = {
  report: "enrolled_device_would_refuse",
  enforce: "enrolled_device_required_refused",
} as const satisfies Record<ActiveMode, string>
const LOG_MESSAGES: Readonly<Record<ActiveMode, string>> = {
  report: "enrolled device would be required",
  enforce: "enrolled device required",
}

async function auditRefusal(
  caller: GateCaller,
  purpose: GatePurpose,
  reason: EnrolledDeviceRefusal,
  clientAddress: string,
  mode: ActiveMode,
): Promise<void> {
  if (!SAMPLERS[mode].allow(`${caller.tenantId}:${caller.userId}:${reason}`, nowMs())) return
  try {
    await db()
      .insert(auditTrailTable)
      .values(
        await signAuditRow(
          auditRow({
            tenantId: caller.tenantId,
            actor: systemActor(clientAddress),
            action: AUDIT_ACTIONS[mode],
            resource: "tenant",
            resourceId: caller.tenantId,
            details: { reason, purpose, subject: caller.userId },
          }),
        ),
      )
  } catch (error) {
    logger.error("enrolled device refusal audit failed", {
      error: error instanceof Error ? error.message : String(error),
    })
  }
}

async function deviceCertHeaders(
  result: Extract<EnforcementResult, { kind: "continue" }>,
  caller: GateCaller,
  policy: UserKeyPolicy,
): Promise<Record<string, string>> {
  const now = new Date(nowMs())
  const cert = certifiedKeyFor(result, now)
  if (!cert) return {}
  try {
    const subject = await certificateSubject(
      result,
      async () => (await findAgentCallerUser(caller.tenantId, caller.userId, caller.subjectSpace))?.id ?? null,
    )
    if (!subject) return {}
    const signer = await loadUserKeySigner(caller.tenantId)
    const issued = await issueDeviceCert(signer, {
      subject,
      now,
      attestationMaxAgeHours: policy.attestationMaxAgeHours,
      cert,
    })
    return { [UserKeyHeaders.HEADERS.deviceCert]: issued.header }
  } catch (error) {
    logger.error("device certificate could not be issued", {
      error: error instanceof Error ? error.message : String(error),
    })
    return {}
  }
}

export async function enrollmentGate(request: Request, purpose: GatePurpose, caller: GateCaller): Promise<GateResult> {
  const clientAddress = trustedClientAddress(request)
  const result = await enforceDeviceEnrollment({
    headers: request.headers,
    purpose,
    tenantId: caller.tenantId,
    deps: deviceProofDeps(),
    sign: signRevocation,
    userKey: {
      deps: userKeyProofDeps({
        tenantId: caller.tenantId,
        subject: caller.userId,
        subjectSpace: caller.subjectSpace,
        clientAddress,
      }),
      bearerHash: await bearerHashOf(request),
      signV2: async (input) => (await loadUserKeySigner(caller.tenantId)).signRevocationV2(input),
    },
  })
  if (result.kind === "respond") return result

  const policy = await loadUserKeyPolicy(caller.tenantId)
  const mode = policy.requireEnrolledDeviceMode
  const refusal =
    mode === "off"
      ? null
      : enrolledDeviceRefusal(result, {
          required: true,
          attestationMaxAgeHours: policy.attestationMaxAgeHours,
          now: new Date(nowMs()),
        })
  if (refusal && mode !== "off") {
    logger.warn(LOG_MESSAGES[mode], { purpose, reason: refusal, mode })
    await auditRefusal(caller, purpose, refusal, clientAddress, mode)
    if (mode === "enforce") {
      return { kind: "respond", response: fixedErrorResponse(403, UserKeyProtocol.ENROLLED_DEVICE_REQUIRED) }
    }
  }
  return { ...result, responseHeaders: await deviceCertHeaders(result, caller, policy) }
}
