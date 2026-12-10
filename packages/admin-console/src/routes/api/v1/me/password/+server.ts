import { z } from "zod"
import { parseBody, handleError, ApiError } from "#lib/server/api-utils.ts"
import { constantTimeEqual, requireAuth, type AuthContext } from "#lib/server/auth.ts"
import { recordConsoleChange } from "#lib/server/console-change.ts"
import { LocalAuth } from "#lib/server/local-auth.ts"
import { LocalAdmin } from "#lib/server/local-admin.ts"
import { LocalPasswordChange } from "#lib/server/local-password-change.ts"
import { resolveAuthMode } from "#lib/server/auth-mode.ts"
import { isAllowedAuthMutationOrigin } from "#lib/server/auth-mutation-origin.ts"
import { CredentialEpoch } from "#lib/server/credential-epoch.ts"
import { trustedClientAddress } from "#lib/server/enrollment/rate-limits.ts"
import { clearAuthCookies, sessionCookieFrom } from "#lib/server/session-cookies.ts"
import { presentedBearer } from "#lib/server/bearer.ts"
import type { RequestHandler } from "./$types"

const changePasswordSchema = z
  .object({
    currentPassword: z.string().max(LocalAuth.MAX_PASSWORD_INPUT_LENGTH).optional(),
    newPassword: LocalAuth.newPasswordSchema,
  })
  .strict()

function isPureBearerRequest(request: Request): boolean {
  const bearer = presentedBearer(request) !== null
  const sessionCookie = sessionCookieFrom(request.headers.get("Cookie")) !== null
  return bearer && !sessionCookie
}

function assertTrustedOrigin(request: Request): void {
  if (isPureBearerRequest(request)) return
  if (!isAllowedAuthMutationOrigin(request)) throw new ApiError(403, "Forbidden")
}

function assertCsrf(request: Request, auth: AuthContext): void {
  if (!auth.session) return
  const header = request.headers.get("x-csrf-token")
  if (!header) throw new ApiError(403, "CSRF token required")
  if (!constantTimeEqual(header, auth.session.csrfToken)) throw new ApiError(403, "CSRF validation failed")
}

export const PUT: RequestHandler = async ({ request, cookies }) => {
  try {
    assertTrustedOrigin(request)
    if (resolveAuthMode() !== "local") {
      throw new ApiError(403, "Local accounts are turned off", "local_accounts_disabled")
    }

    const auth = await requireAuth(request)
    assertCsrf(request, auth)
    const body = await parseBody(request, changePasswordSchema)

    const identity = await LocalAdmin.resolveLocalUser({ tenantId: auth.tenantId, userId: auth.userId })
    if (!identity) throw new ApiError(404, "User not found.")
    if (identity.credentialVersion !== (auth.credentialVersion ?? 0)) {
      throw new ApiError(409, "Your password was changed in another session. Sign in again.", "credential_conflict")
    }

    const { credentials, revoked } = await LocalPasswordChange.apply({
      identity,
      newPassword: body.newPassword,
      currentPassword: body.currentPassword,
      clientAddress: trustedClientAddress(request),
    })
    if (auth.session) clearAuthCookies(cookies)

    await recordConsoleChange(auth, request, 200, {
      resource: "user_password",
      resourceId: identity.userUuid,
      action: "password.change",
      fields: ["password"],
      details: {
        forcedChange: identity.mustChangePassword,
        currentPasswordVerified: !identity.mustChangePassword,
        ...CredentialEpoch.revocationAuditDetails(revoked, credentials),
      },
    })

    return Response.json({ data: { reauthenticationRequired: true } }, { headers: { "Cache-Control": "no-store" } })
  } catch (e) {
    return handleError(e)
  }
}
