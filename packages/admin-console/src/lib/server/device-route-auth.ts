import { ApiError } from "#lib/server/api-utils.ts"
import { auditLogAccessDenial } from "#lib/server/audit.ts"
import { requireAuth, type AuthContext } from "#lib/server/auth.ts"
import { logger } from "#lib/server/server-logger.ts"

export const DEVICE_CALLER_REQUIRED = "device_caller_required"

const DEVICE_CALLER_REQUIRED_MESSAGE =
  "This route accepts enrolled device callers only. Sign-in sessions use the console API instead."

export function deviceCallerRequired(): ApiError {
  return new ApiError(403, DEVICE_CALLER_REQUIRED_MESSAGE, DEVICE_CALLER_REQUIRED)
}

export async function requireDeviceAuth(request: Request): Promise<AuthContext> {
  const auth = await requireAuth(request)
  if (!auth.session) return auth
  logger.warn("browser session refused on a device route", {
    event: "device_route",
    outcome: "browser_session_refused",
    method: request.method,
    path: new URL(request.url).pathname,
  })
  await auditLogAccessDenial({
    request,
    status: 403,
    auth: { tenantId: auth.tenantId, userId: auth.userId, subjectSpace: auth.subjectSpace, email: auth.email },
  })
  throw deviceCallerRequired()
}
