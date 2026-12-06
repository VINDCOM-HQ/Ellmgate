import { ApiError } from "@vindcom/platform-core/http/api-error"
import { GLOBAL_ADMINISTRATOR_PERMISSIONS } from "#lib/built-in-roles.ts"
import { requiresCsrfCheck } from "#lib/server/request-path.ts"
import {
  ADMIN_USER_ID,
  FOREIGN_TENANT_ID,
  HOME_TENANT_ID,
  MEMBER_USER_ID,
} from "#lib/server/route-access.test-fixture.ts"

export const SESSION_CSRF_TOKEN = "csrf-token-session-route"
export const OTHER_MEMBER_USER_ID = "b3000000-0000-4000-8000-000000000003"
export const FOREIGN_ADMIN_USER_ID = "b9000000-0000-4000-8000-000000000009"

export interface SessionPrincipal {
  readonly tenantId: string
  readonly userId: string
  readonly email: string
  readonly flags: Readonly<Record<string, boolean>>
}

export interface SessionAuthContext {
  tenantId: string
  userId: string
  email: string
  roles: string[]
  session: { id: string; csrfToken: string; userId: string; tenantId: string }
}

export const PRINCIPALS = {
  admin: {
    tenantId: HOME_TENANT_ID,
    userId: ADMIN_USER_ID,
    email: "admin@corp.example",
    flags: { ...GLOBAL_ADMINISTRATOR_PERMISSIONS },
  },
  member: { tenantId: HOME_TENANT_ID, userId: MEMBER_USER_ID, email: "member@corp.example", flags: {} },
  otherMember: {
    tenantId: HOME_TENANT_ID,
    userId: OTHER_MEMBER_USER_ID,
    email: "other@corp.example",
    flags: {},
  },
  foreignAdmin: {
    tenantId: FOREIGN_TENANT_ID,
    userId: FOREIGN_ADMIN_USER_ID,
    email: "admin@foreign.example",
    flags: { ...GLOBAL_ADMINISTRATOR_PERMISSIONS },
  },
} as const satisfies Record<string, SessionPrincipal>

export function createSessionAccess() {
  const state: { current: SessionPrincipal | null } = { current: PRINCIPALS.admin }

  const current = (): SessionPrincipal => {
    if (!state.current) throw new ApiError(401, "Missing or invalid authentication")
    return state.current
  }

  const contextFor = (p: SessionPrincipal): SessionAuthContext => ({
    tenantId: p.tenantId,
    userId: p.userId,
    email: p.email,
    roles: [],
    session: { id: `session-${p.userId}`, csrfToken: SESSION_CSRF_TOKEN, userId: p.userId, tenantId: p.tenantId },
  })

  const requireAuth = async (_request: Request): Promise<SessionAuthContext> => contextFor(current())

  const requireRole = async (_request: Request, required: string | readonly string[]): Promise<SessionAuthContext> => {
    const p = current()
    const permissions = typeof required === "string" ? [required] : required
    if (!permissions.some((key) => p.flags[key] === true))
      throw new ApiError(403, "Insufficient permissions", "forbidden", {
        details: { permission: permissions.join(" | ") },
      })
    return contextFor(p)
  }

  const requirePermission = async (_request: Request, permission: string): Promise<SessionAuthContext> => {
    const p = current()
    if (p.flags[permission]) return contextFor(p)
    throw new ApiError(403, "Insufficient permissions", "forbidden", { details: { permission } })
  }

  const requireAnyPermission = async (
    _request: Request,
    permissions: readonly string[],
  ): Promise<SessionAuthContext> => {
    const p = current()
    if (permissions.some((key) => p.flags[key] === true)) return contextFor(p)
    throw new ApiError(403, "Insufficient permissions")
  }

  return {
    signIn(next: SessionPrincipal): void {
      state.current = next
    },
    signOut(): void {
      state.current = null
    },
    current(): SessionPrincipal | null {
      return state.current
    },
    requireAuth,
    requireRole,
    requirePermission,
    requireAnyPermission,
  }
}

export type SessionAccess = ReturnType<typeof createSessionAccess>

export interface SessionRequestOptions {
  readonly method?: string
  readonly body?: unknown
  readonly rawBody?: string
  readonly contentType?: string
  readonly csrf?: boolean | string
  readonly headers?: Readonly<Record<string, string>>
}

export function sessionRequest(url: string, options: SessionRequestOptions = {}): Request {
  const method = options.method ?? "GET"
  const headers: Record<string, string> = {}
  const hasBody = options.body !== undefined || options.rawBody !== undefined
  if (hasBody) headers["content-type"] = options.contentType ?? "application/json"
  const unsafe = !["GET", "HEAD", "OPTIONS"].includes(method)
  if (unsafe && options.csrf !== false) {
    headers["x-csrf-token"] = typeof options.csrf === "string" ? options.csrf : SESSION_CSRF_TOKEN
  }
  const body = options.rawBody ?? (options.body === undefined ? undefined : JSON.stringify(options.body))
  return new Request(url, { method, headers: { ...headers, ...options.headers }, body })
}

export function sessionEvent(url: string, options: SessionRequestOptions = {}, params: Record<string, string> = {}) {
  return { request: sessionRequest(url, options), url: new URL(url), params } as never
}

export function isCsrfGuarded(path: string, method: string): boolean {
  return requiresCsrfCheck(path, method)
}
