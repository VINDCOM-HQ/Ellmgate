import { nowMs } from "@vindcom/admin-console-core/clock"
import { eq } from "drizzle-orm"
import { db } from "#db"
import { roleTable } from "#schema"
import { auditLog } from "#lib/server/audit.ts"
import { parseBody, handleError, ApiError } from "#lib/server/api-utils.ts"
import { computeConfigVersion } from "#lib/server/config-version.ts"
import { getEffectiveLicenseContext } from "#lib/server/license-features.ts"
import { UpnMismatch } from "@vindcom/platform-core/security/upn-mismatch"
import { License } from "@vindcom/platform-core/schemas/license"
import { matchRolesForTenantSubject } from "#lib/server/subject-role-resolution.ts"
import { roleSubjectOf } from "#lib/server/role-subject.ts"
import { buildLimitSubject, evaluateTokenLimits, toHeartbeatBlockState } from "#lib/server/token-limit-evaluator.ts"
import { resolveHeartbeatAgentType } from "#lib/server/heartbeat-agent-type.ts"
import { upsertAgentRegistration } from "#lib/server/agent-registration.ts"
import { presentedDeviceCredential } from "#lib/server/device-credential.ts"
import { CommunityClient } from "@vindcom/platform-core/auth/community-clients"
import { requireDeviceCaller, type DeviceEnrollment } from "#lib/server/device-caller.ts"
import { bindRegistrationToActivation } from "#lib/server/enrollment/activation-store.ts"
import { DeviceHeartbeat } from "@vindcom/platform-core/device-api/heartbeat"
import { ConsoleContract } from "@vindcom/platform-core/device-api/console-contract"
import { alertElevatedWithoutException } from "#lib/server/elevated-execution/device-report.ts"
import type { RequestHandler } from "./$types"

export const POST: RequestHandler = async ({ request }) => {
  try {
    const caller = await requireDeviceCaller(request, "heartbeat", "report")
    if (caller.kind === "respond") return caller.response
    const { auth, user, suspended, enrollment } = caller
    const body = await parseBody(request, DeviceHeartbeat.Request)
    const credential = presentedDeviceCredential(body.device)
    const agentType = resolveHeartbeatAgentType({ clientId: auth.clientId, claimed: body.agentType })
    const now = new Date(nowMs())

    if (!user) {
      throw new ApiError(404, "User not provisioned yet — send a bootstrap request first")
    }
    const dbUserId = user.id

    const hostname = body.hostname

    const upnMismatch = isTrustedBrowserClient(auth.clientId)
      ? false
      : UpnMismatch.detect(hostname, user.email, user.displayName)

    const licenseCtx = await getEffectiveLicenseContext(auth.tenantId)
    const binding = enrollmentBinding(enrollment)

    const registration = await upsertAgentRegistration({
      tenantId: auth.tenantId,
      userId: dbUserId,
      hostname,
      rawHostname: body.hostname,
      agentVersion: body.agentVersion,
      engineVersion: body.engineVersion ?? null,
      configStatus: body.configStatus ?? null,
      configContract: body.configContract ?? null,
      execution: body.execution,
      agentType,
      clientId: auth.clientId ?? null,
      sessionCount: body.sessionCount,
      uptimeSeconds: body.uptimeSeconds,
      machineUpn: body.machineUpn,
      upnMismatch,
      now,
      credential,
      activationId: binding?.activationId ?? null,
    })
    const agentId = registration.agentId
    const revoked = registration.revokedAt !== null
    if (binding && agentId && !revoked) {
      await bindRegistrationToActivation({ agentId, ...binding, now })
    }
    if (!suspended && !revoked) {
      await alertElevatedWithoutException({
        auth,
        request,
        userId: dbUserId,
        agentId,
        enrollment,
        execution: body.execution,
        reportedHostname: hostname,
        now,
      })
    }

    const { usageLimits, blocked, blockedUntil } = await evaluateLimits(
      auth.tenantId,
      dbUserId,
      roleSubjectOf(auth),
      auth.roles,
      now,
    )

    const licensed = licenseCtx.licensed
    const effectiveBlocked = suspended || revoked || blocked || !licensed
    const effectiveBlockedReason: DeviceHeartbeat.BlockedReason | null = suspended
      ? "account_suspended"
      : revoked
        ? "registration_revoked"
        : !licensed
          ? "license_not_activated"
          : blocked
            ? "quota_exceeded"
            : null
    const effectiveBlockedUntil = suspended || revoked ? null : blockedUntil

    const configVersion = await computeConfigVersion(auth.tenantId)

    const licenseWarnings: DeviceHeartbeat.LicenseWarning[] = []
    if (licenseCtx.enforced) {
      licenseWarnings.push("license_enforcement_active")
    }
    if (licenseCtx.expiresAt) {
      const daysUntilExpiry = (licenseCtx.expiresAt.getTime() - now.getTime()) / 86400_000
      if (daysUntilExpiry <= 14 && daysUntilExpiry > 0) {
        licenseWarnings.push("license_expiring")
      }
    }
    if (licenseCtx.status === "grace_period") {
      licenseWarnings.push("grace_period_active")
    }

    const refusal = suspended ? "account_suspended" : revoked ? "registration_revoked" : null
    if (refusal) {
      await auditLog(auth, request, 403, {
        action: "heartbeat_refused",
        resource: "agent_registration",
        resourceId: agentId ?? undefined,
        details: { reason: refusal, agentType },
      })
    } else if (body.configStatus) {
      await auditLog(auth, request, 200, {
        action: "agent_config_format_unsupported",
        resource: "agent_registration",
        resourceId: agentId ?? undefined,
        details: { configStatus: body.configStatus, agentType, engineVersion: body.engineVersion ?? null },
      })
    }
    if (!refusal && registration.device) {
      await auditLog(auth, request, 200, {
        action: "device_credential_issued",
        resource: "agent_registration",
        resourceId: agentId ?? undefined,
        details: { agentType, deviceId: registration.device.id },
      })
    }
    const responseBody: DeviceHeartbeat.ResponseBody = {
      data: {
        ...(registration.device ? { device: registration.device } : {}),
        configVersion,
        serverTime: now.toISOString(),
        usageLimits,
        blocked: effectiveBlocked,
        blockedReason: effectiveBlocked ? effectiveBlockedReason : null,
        blockedUntil: effectiveBlocked ? (effectiveBlockedUntil ?? null) : null,
        license: {
          tier: licenseCtx.tier,
          licensed: licenseCtx.licensed,
          features: licenseFeatureFlags(licenseCtx.features),
          expiresAt: licenseCtx.expiresAt?.toISOString() ?? null,
          status: License.StatusSchema.parse(licenseCtx.status),
          warnings: licenseWarnings,
          gracePeriodUntil: licenseCtx.gracePeriodUntil?.toISOString() ?? null,
          enforced: licenseCtx.enforced,
        },
      },
    }
    return Response.json(responseBody, {
      headers: { ...enrollment.responseHeaders, ...ConsoleContract.header(), "cache-control": "no-store" },
    })
  } catch (e) {
    return handleError(e)
  }
}

function licenseFeatureFlags(features: Record<string, unknown>): Record<string, boolean> {
  return Object.fromEntries(
    Object.entries(features).filter((entry): entry is [string, boolean] => typeof entry[1] === "boolean"),
  )
}

function enrollmentBinding(
  enrollment: DeviceEnrollment,
): { tenantId: string; activationId: string; userKeyId: string | null } | null {
  if (enrollment.userKey) {
    const { key } = enrollment.userKey
    return { tenantId: key.tenantId, activationId: key.activationId, userKeyId: key.id }
  }
  if (enrollment.activation) {
    return { tenantId: enrollment.activation.tenantId, activationId: enrollment.activation.id, userKeyId: null }
  }
  return null
}

function isTrustedBrowserClient(clientId: string | undefined): boolean {
  if (!clientId || !CommunityClient.isValid(clientId)) return false
  return CommunityClient.agentType(clientId) === "webui"
}

async function evaluateLimits(tenantId: string, userId: string, subjectId: string, groups: string[], now: Date) {
  const roles = await db()
    .select({
      id: roleTable.id,
      idpGroupIds: roleTable.idpGroupIds,
      entraGroupIds: roleTable.entraGroupIds,
      applicability: roleTable.applicability,
      permissions: roleTable.permissions,
    })
    .from(roleTable)
    .where(eq(roleTable.tenantId, tenantId))
  const matchedRoleIds = (await matchRolesForTenantSubject({ tenantId, subjectId, groups, roles })).map(
    (role) => role.id,
  )
  const subject = await buildLimitSubject(tenantId, userId, matchedRoleIds, now)
  return toHeartbeatBlockState(await evaluateTokenLimits(subject, now))
}
