import { nowMs as clockNowMs } from "@vindcom/admin-console-core/clock"
import { z } from "zod"
import { ConfigSignature } from "@vindcom/platform-core/security/config-signature"
import { requireAuth, requireRole, validateCsrf, type AuthContext } from "#lib/server/auth.ts"
import { auditLog } from "#lib/server/audit.ts"
import { recordConsoleChange } from "#lib/server/console-change.ts"
import { ApiError, handleError, parseBody } from "#lib/server/api-utils.ts"
import { LocalAdmin } from "#lib/server/local-admin.ts"
import { resolveOwner, type OwnerContext } from "#lib/server/disaster-recovery/owner.ts"
import { evaluateOwnerStepUp, ssoAuthenticatedAtMs } from "#lib/server/disaster-recovery/step-up.ts"
import {
  generateRecoveryKeyOnce,
  loadRecoveryKeyStatus,
  RecoveryKeyError,
  rotateRecoveryKey,
} from "#lib/server/disaster-recovery/recovery-key-store.ts"

const NO_STORE = { "Cache-Control": "no-store" }
const RESOURCE = "deployment_recovery_key"
const Password = z.string().min(1).max(512)
const GENERATED_FIELDS = ["kid", "publicKey", "source"] as const
const ROTATED_FIELDS = ["kid", "publicKey", "source", "rotatedFromKid", "rotationSig"] as const

const GenerateRequest = z.strictObject({ password: Password.optional() })
const RotationRequest = z.strictObject({
  password: Password.optional(),
  rotation: z.strictObject(ConfigSignature.Link.shape),
})
type SteppedUpRequest = { readonly password?: string }

async function refuse(auth: AuthContext, request: Request, status: number, reason: string): Promise<void> {
  await auditLog(auth, request, status, { resource: RESOURCE, action: `${RESOURCE}.refused`, details: { reason } })
}

async function requireSteppedUpOwner(
  auth: AuthContext,
  request: Request,
  body: SteppedUpRequest,
): Promise<OwnerContext> {
  const session = auth.session
  if (!session) throw new ApiError(403, "This action requires an interactive session")
  const owner = await resolveOwner(auth)
  if (!owner?.isOwner) {
    await refuse(auth, request, 403, "not_owner")
    throw new ApiError(403, "Only the deployment owner can manage the recovery key")
  }
  const passwordValid =
    owner.authSource === "local" && body.password
      ? await LocalAdmin.verifyCurrentPassword({ userUuid: owner.userUuid, password: body.password })
      : false
  const stepUp = evaluateOwnerStepUp({
    authSource: owner.authSource,
    passwordProvided: Boolean(body.password),
    passwordValid,
    authenticatedAtMs: owner.authSource === "local" ? null : ssoAuthenticatedAtMs(session),
    nowMs: clockNowMs(),
  })
  if (stepUp) {
    await refuse(auth, request, stepUp.status, stepUp.code)
    throw new ApiError(stepUp.status, stepUp.message, stepUp.code)
  }
  return owner
}

async function generate(auth: AuthContext, request: Request, owner: OwnerContext): Promise<Response> {
  const result = await generateRecoveryKeyOnce({
    tenantId: auth.tenantId,
    source: "generated",
    actorId: owner.userUuid,
  })
  if (!result.created) {
    throw new ApiError(
      409,
      "A recovery key already exists. Replacing it requires a rotation proof signed with the current recovery key.",
      "recovery_key_exists",
    )
  }
  await recordConsoleChange(auth, request, 200, {
    resource: RESOURCE,
    action: `${RESOURCE}.generated`,
    fields: GENERATED_FIELDS,
    details: { kid: result.sheet.kid },
  })
  return Response.json(
    { data: { sheet: result.sheet, status: await loadRecoveryKeyStatus(auth.tenantId) } },
    { headers: NO_STORE },
  )
}

async function rotate(
  auth: AuthContext,
  request: Request,
  owner: OwnerContext,
  rotation: ConfigSignature.Link,
): Promise<Response> {
  try {
    const status = await rotateRecoveryKey({ tenantId: auth.tenantId, link: rotation, actorId: owner.userUuid })
    await recordConsoleChange(auth, request, 200, {
      resource: RESOURCE,
      action: `${RESOURCE}.rotated`,
      fields: ROTATED_FIELDS,
      details: { kid: rotation.kid },
    })
    return Response.json({ data: { status } }, { headers: NO_STORE })
  } catch (error) {
    if (!(error instanceof RecoveryKeyError)) throw error
    if (error.code === "not_configured") {
      throw new ApiError(409, "No recovery key is configured; generate one instead.", "recovery_key_missing")
    }
    await refuse(auth, request, 403, "invalid_rotation_proof")
    throw new ApiError(403, "The rotation proof is not signed by the current recovery key.", "invalid_rotation_proof")
  }
}

async function interactiveAuth(request: Request): Promise<AuthContext> {
  const auth = await requireAuth(request)
  if (!auth.session) throw new ApiError(403, "This action requires an interactive session", "forbidden")
  validateCsrf(request, auth.session)
  return auth
}

export async function recoveryKeyStatus(request: Request): Promise<Response> {
  try {
    const auth = await requireRole(request, ["manage_platform", "view_configuration"])
    return Response.json({ data: await loadRecoveryKeyStatus(auth.tenantId) }, { headers: NO_STORE })
  } catch (e) {
    return handleError(e)
  }
}

export async function generateRecoveryKey(request: Request): Promise<Response> {
  try {
    const auth = await interactiveAuth(request)
    const body = await parseBody(request, GenerateRequest)
    const owner = await requireSteppedUpOwner(auth, request, body)
    return await generate(auth, request, owner)
  } catch (e) {
    return handleError(e)
  }
}

export async function rotateRecoveryKeyRoute(request: Request): Promise<Response> {
  try {
    const auth = await interactiveAuth(request)
    const body = await parseBody(request, RotationRequest)
    const owner = await requireSteppedUpOwner(auth, request, body)
    return await rotate(auth, request, owner, body.rotation)
  } catch (e) {
    return handleError(e)
  }
}
