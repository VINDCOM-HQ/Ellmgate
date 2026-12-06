import { nowMs } from "@vindcom/admin-console-core/clock"
import { EnrollmentUserKeyAdmin } from "@vindcom/platform-core/schemas/enrollment-user-key-admin"
import { requireRole } from "#lib/server/auth.ts"
import { ApiError, handleError, parseBody } from "#lib/server/api-utils.ts"
import { adminMutation } from "#lib/server/enrollment/admin-route.ts"
import { requireOwnerStepUp } from "#lib/server/enrollment/owner-step-up.ts"
import {
  DISABLE_ENROLLED_DEVICE_WORDING,
  REPORT_ENROLLED_DEVICE_WORDING,
  WIDEN_ATTESTATION_WINDOW_WORDING,
} from "#lib/server/enrollment/step-up.ts"
import { updateUserKeySettings } from "#lib/server/enrollment/user-key-admin.ts"
import { loadUserKeyPolicy, type UserKeyPolicy } from "#lib/server/enrollment/user-key-policy.ts"
import { readGatewayFeedStatus } from "#lib/server/enrollment/gateway-feed-poll.ts"
import {
  allRecentPollersEnforce,
  allRecentPollersSupportReport,
  readGatewayPollers,
} from "#lib/server/enrollment/gateway-pollers.ts"
import { enterpriseWebuiStatus, exemptBrowserClients } from "#lib/server/gateway-device-policy.ts"
import { IdentityProviderStore } from "#lib/server/identity-provider-store.ts"
import { NO_STORE } from "#lib/server/enrollment/http.ts"
import type { RequestHandler } from "./$types"

type Mode = EnrollmentUserKeyAdmin.EnrolledDeviceMode
type Changes = Omit<EnrollmentUserKeyAdmin.SettingsUpdate, "password">

const MODE_RANK: Readonly<Record<Mode, number>> = { off: 0, report: 1, enforce: 2 }

function entering(before: UserKeyPolicy, changes: Changes, mode: Mode): boolean {
  return changes.requireEnrolledDeviceMode === mode && before.requireEnrolledDeviceMode !== mode
}

async function settings(tenantId: string): Promise<EnrollmentUserKeyAdmin.Settings> {
  const [policy, identityProvider] = await Promise.all([
    loadUserKeyPolicy(tenantId),
    IdentityProviderStore.readForGateway(),
  ])
  return EnrollmentUserKeyAdmin.Settings.parse({
    ...policy,
    exemptBrowserClients: exemptBrowserClients(identityProvider),
    enterpriseWebui: enterpriseWebuiStatus(identityProvider),
  })
}

async function gatewaysConfirm(capable: typeof allRecentPollersEnforce): Promise<boolean> {
  const [gateway, pollers] = await Promise.all([readGatewayFeedStatus(), readGatewayPollers()])
  return gateway.state === "confirmed" && pollers !== null && capable(pollers, nowMs())
}

async function requireGatewayConfirmation(before: UserKeyPolicy, changes: Changes): Promise<void> {
  if (entering(before, changes, "enforce") && !(await gatewaysConfirm(allRecentPollersEnforce))) {
    throw new ApiError(
      409,
      "Every gateway must support device enforcement and one must have polled the revocation feed in the last five minutes. Update the gateways and try again.",
      "gateway_enforcement_unconfirmed",
    )
  }
  if (entering(before, changes, "report") && !(await gatewaysConfirm(allRecentPollersSupportReport))) {
    throw new ApiError(
      409,
      "Every gateway must support report mode and one must have polled the revocation feed in the last five minutes. Update the gateways and try again.",
      "gateway_report_unconfirmed",
    )
  }
}

function stepUpWording(before: UserKeyPolicy, changes: Changes) {
  const target = changes.requireEnrolledDeviceMode
  if (target !== undefined && MODE_RANK[target] < MODE_RANK[before.requireEnrolledDeviceMode]) {
    return target === "off" ? DISABLE_ENROLLED_DEVICE_WORDING : REPORT_ENROLLED_DEVICE_WORDING
  }
  if (changes.attestationMaxAgeHours !== undefined && changes.attestationMaxAgeHours > before.attestationMaxAgeHours) {
    return WIDEN_ATTESTATION_WINDOW_WORDING
  }
  return null
}

export const GET: RequestHandler = async ({ request }) => {
  try {
    const auth = await requireRole(request, ["manage_devices", "view_configuration"])
    return Response.json({ data: await settings(auth.tenantId) }, { headers: NO_STORE })
  } catch (e) {
    return handleError(e)
  }
}

export const PATCH: RequestHandler = async ({ request }) => {
  try {
    const context = await adminMutation(request)
    if (context instanceof Response) return context
    const { password, ...changes } = await parseBody(request, EnrollmentUserKeyAdmin.SettingsUpdate)
    await updateUserKeySettings({
      tenantId: context.auth.tenantId,
      changes,
      actor: context.actorRef,
      authorise: async (before) => {
        await requireGatewayConfirmation(before, changes)
        const wording = stepUpWording(before, changes)
        if (wording) await requireOwnerStepUp(context.auth, context.actor, password, context.clientAddress, wording)
      },
    })
    return Response.json({ data: await settings(context.auth.tenantId) }, { headers: NO_STORE })
  } catch (e) {
    return handleError(e)
  }
}
