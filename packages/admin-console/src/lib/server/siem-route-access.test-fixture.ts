import { ApiError } from "@vindcom/platform-core/http/api-error"
import type { AccessSimulator } from "./route-access.test-fixture"

export const SIEM_TEST_CSRF_TOKEN = "csrf-token-siem"

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"])

async function checked(access: AccessSimulator, request: Request): Promise<void> {
  await access.requireAuth(request)
  if (!SAFE_METHODS.has(request.method) && request.headers.get("x-csrf-token") !== SIEM_TEST_CSRF_TOKEN) {
    throw new ApiError(403, "CSRF validation failed")
  }
}

export function csrfEnforcingAccess(access: AccessSimulator) {
  return {
    requirePermission: async (request: Request, permission: string) => {
      await checked(access, request)
      return access.requirePermission(request, permission)
    },
    requireRole: async (request: Request, role: string) => {
      await checked(access, request)
      return access.requireRole(request, role)
    },
  }
}

export function siemRequest(
  path: string,
  method: string,
  body?: unknown,
  options: { readonly csrf?: boolean; readonly raw?: string } = {},
): Request {
  const headers: Record<string, string> = {}
  if (body !== undefined || options.raw !== undefined) headers["content-type"] = "application/json"
  if (options.csrf !== false && !SAFE_METHODS.has(method)) headers["x-csrf-token"] = SIEM_TEST_CSRF_TOKEN
  return new Request(`http://localhost${path}`, {
    method,
    headers,
    body: options.raw ?? (body === undefined ? undefined : JSON.stringify(body)),
  })
}
