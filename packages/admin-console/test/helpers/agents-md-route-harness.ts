import { mock } from "bun:test"
import { ApiError } from "#lib/server/api-utils.ts"
import * as actualEnv from "#runtime-env"

export const TENANT = "11110000-0000-4000-8000-000000000001"
export const FOREIGN_ID = "99990000-0000-4000-8000-000000000009"
export const CSRF_TOKEN = "csrf-token-agents-md"

export type AuthMode = "admin" | "member" | "unauthenticated"

export const harness = {
  authMode: "admin" as AuthMode,
  requiredPermissions: [] as string[],
  published: [] as Array<{ tenantId: string; source: string }>,
  audits: [] as Array<{ status: number; details: Record<string, unknown> | undefined }>,
}

export function resetHarness(): void {
  harness.authMode = "admin"
  harness.requiredPermissions.length = 0
  harness.published.length = 0
  harness.audits.length = 0
}

function isSafeMethod(method: string): boolean {
  return method === "GET" || method === "HEAD" || method === "OPTIONS"
}

export function installRouteMocks(): void {
  mock.module("#runtime-env", () => ({ ...actualEnv, env: () => ({}) }))
  mock.module("#lib/server/auth.ts", () => ({
    requireAuth: async () => {
      if (harness.authMode === "unauthenticated") throw new ApiError(401, "Unauthorized")
      return { tenantId: TENANT, userId: "admin-subject", email: "admin@example.test", roles: [], session: null }
    },
    requireRole: async (request: Request, permission: string) => {
      harness.requiredPermissions.push(permission)
      if (harness.authMode === "unauthenticated") throw new ApiError(401, "Unauthorized")
      if (!isSafeMethod(request.method) && request.headers.get("x-csrf-token") !== CSRF_TOKEN) {
        throw new ApiError(403, "CSRF validation failed")
      }
      if (harness.authMode === "member") throw new ApiError(403, "Forbidden")
      return { tenantId: TENANT, userId: "admin-subject", email: "admin@example.test", roles: [], session: null }
    },
  }))
  mock.module("#lib/server/audit.ts", () => ({
    auditLog: async (
      _auth: unknown,
      _request: Request,
      status: number,
      options?: { details?: Record<string, unknown> },
    ) => {
      harness.audits.push({ status, details: options?.details })
    },
  }))
  mock.module("#lib/server/config-publisher.ts", () => ({
    ConfigPublisher: {
      publishConfigChanged: async (tenantId: string, source: string) => {
        harness.published.push({ tenantId, source })
      },
    },
  }))
}

export function buildRequest(
  path: string,
  method: string,
  body?: unknown,
  options: { csrf?: boolean; raw?: string } = {},
): Request {
  const headers: Record<string, string> = {}
  if (body !== undefined || options.raw !== undefined) headers["content-type"] = "application/json"
  if (options.csrf !== false && !isSafeMethod(method)) headers["x-csrf-token"] = CSRF_TOKEN
  return new Request(`http://localhost${path}`, {
    method,
    headers,
    body: options.raw ?? (body === undefined ? undefined : JSON.stringify(body)),
  })
}
