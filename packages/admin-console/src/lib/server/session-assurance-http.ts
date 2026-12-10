import { z } from "zod"
import { requireRole, validateCsrf, type AuthContext } from "#lib/server/auth.ts"
import { handleError, parseBody, apiErrorResponse } from "#lib/server/api-utils.ts"
import { resolveAuthMode } from "#lib/server/auth-mode.ts"
import { requireIdentityProviderLicence } from "#lib/server/identity-provider-licence.ts"
import { recordConsoleChange } from "#lib/server/console-change.ts"
import { LocalAuth } from "#lib/server/local-auth.ts"
import { resolveAdminActor } from "#lib/server/enrollment/admin-actor.ts"
import { requireOwnerStepUp } from "#lib/server/enrollment/owner-step-up.ts"
import { trustedClientAddress } from "#lib/server/enrollment/rate-limits.ts"
import { SessionAssurance } from "#lib/session-assurance.ts"
import { AgentSessionAssurance } from "#lib/server/agent-session-assurance.ts"
import { IdentityProviderIssuer } from "#lib/server/identity-provider-issuer.ts"

const NO_STORE = { "Cache-Control": "no-store" }
const RESOURCE = "agent_session_assurance"
const Password = z.string().min(1).max(LocalAuth.MAX_PASSWORD_INPUT_LENGTH).optional()

const DowngradeConfirmation = z.strictObject({ password: Password })
const Pin = z.strictObject({
  pinned: z.boolean(),
  password: Password,
  acknowledgeUnobserved: z.boolean().optional(),
})

const STEP_UP_WORDING = {
  session: "Changing how agent sessions are timed requires an interactive session",
  owner: "Only the owner can relax how agent sessions are timed",
  password: "Enter your password to confirm this change",
}

type ConflictCode =
  | "session_assurance_pinned"
  | "no_pending_downgrade"
  | "idp_auth_time_missing"
  | "idp_auth_time_unobserved"
  | "identity_provider_required"

function conflictMessage(code: ConflictCode): string {
  switch (code) {
    case "session_assurance_pinned":
      return "Turn off strict mode before switching to engine-tracked sessions"
    case "no_pending_downgrade":
      return "No pending change to confirm"
    case "idp_auth_time_missing":
      return "Strict mode needs an identity provider that sends auth_time; it would refuse every agent token"
    case "idp_auth_time_unobserved":
      return "No agent has signed in through this identity provider yet, so it is not known whether it sends auth_time; acknowledge that strict mode refuses every agent token without it to turn it on"
    case "identity_provider_required":
      return "Strict mode applies to an enabled identity provider whose agent tokens the gateway checks; configure one first"
  }
}

function conflict(code: ConflictCode): Response {
  return apiErrorResponse({ status: 409, code, message: conflictMessage(code) }, NO_STORE)
}

async function stepUp(auth: AuthContext, request: Request, password: string | undefined): Promise<void> {
  const actor = await resolveAdminActor(auth)
  const clientAddress = trustedClientAddress(request)
  await requireOwnerStepUp(auth, actor, password, clientAddress, STEP_UP_WORDING)
}

async function adminAuth(request: Request): Promise<AuthContext> {
  const auth = await requireRole(request, "manage_platform")
  if (auth.session) validateCsrf(request, auth.session)
  return auth
}

export async function confirmSessionAssuranceDowngrade(request: Request): Promise<Response> {
  try {
    const auth = await adminAuth(request)
    const body = await parseBody(request, DowngradeConfirmation)
    await stepUp(auth, request, body.password)
    const change = await AgentSessionAssurance.confirmDowngrade(auth.tenantId, await IdentityProviderIssuer.current())
    if (change === "pinned") return conflict("session_assurance_pinned")
    if (change === "nothing_pending") return conflict("no_pending_downgrade")
    await recordConsoleChange(auth, request, 200, {
      action: "agent_session_assurance_confirm_downgrade",
      resource: RESOURCE,
      resourceKey: change.issuer,
      before: { level: change.from },
      after: { level: change.to },
      details: { issuer: change.issuer, cause: change.cause },
    })
    return Response.json({ data: change }, { headers: NO_STORE })
  } catch (e) {
    return handleError(e)
  }
}

export async function setSessionAssurancePin(request: Request): Promise<Response> {
  try {
    const auth = await adminAuth(request)
    const body = await parseBody(request, Pin)
    if (body.pinned) await requireIdentityProviderLicence()
    if (!body.pinned) await stepUp(auth, request, body.password)
    const change = await AgentSessionAssurance.setPinned(
      auth.tenantId,
      await IdentityProviderIssuer.current(),
      body.pinned,
      body.acknowledgeUnobserved === true,
    )
    if (change === "not_idp_auth_time") return conflict("idp_auth_time_missing")
    if (change === "idp_auth_time_unobserved" || change === "identity_provider_required") return conflict(change)
    if (change !== "unchanged") {
      await recordConsoleChange(auth, request, 200, {
        action: "agent_session_assurance_pin",
        resource: RESOURCE,
        resourceKey: change.issuer,
        before: { pinned: change.from },
        after: { pinned: change.to },
        details: { issuer: change.issuer, unobserved: change.unobserved },
      })
    }
    return Response.json({ data: { pinned: body.pinned } }, { headers: NO_STORE })
  } catch (e) {
    return handleError(e)
  }
}
