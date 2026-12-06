import { afterAll, beforeAll, mock, spyOn } from "bun:test"

export const realSchema = await import("./schema/index")
export const realConfigPublisher = await import("#lib/server/config-publisher.ts")
export const realIntegrationServiceUser = await import("#lib/server/integration-service-user.ts")
export const realGatewayAuth = await import("#lib/server/gateway-auth.ts")
export const realEnv = await import("./runtime-env")
export const realDb = await import("./db/index")
export const realDrizzle = await import("drizzle-orm")
export const realEnterpriseLoader = await import("#lib/server/enterprise-loader.ts")
export const realFirstRunSetup = await import("#lib/server/first-run-setup.ts")

mock.module("$app/env", () => ({ building: false }))

mock.module("#db", () => ({
  ...realDb,
  db: () => ({
    execute: async () => {
      throw new Error("db unavailable in tests")
    },
    delete: () => ({ where: () => ({ returning: async () => [] }) }),
    insert: () => ({ values: () => ({ onConflictDoUpdate: async () => {} }) }),
  }),
}))

mock.module("#schema", () => ({
  ...realSchema,
  userTable: { tenantId: "tenantId", idpUserId: "idpUserId" },
  agentRegistrationTable: {
    agentType: "agentType",
    lastHeartbeatAt: "lastHeartbeatAt",
    updatedAt: "updatedAt",
    id: "id",
  },
}))

export const hookState = {
  secureCookies: false,
  sessions: new Map<
    string,
    { tenantId: string; userId: string; csrfToken: string; passwordChangeRequired?: boolean }
  >(),
  brandingAsset: null as Uint8Array | null,
  sso: false,
  addressAllowance: Number.POSITIVE_INFINITY,
  limiterLog: [] as string[],
  serviceToken: `service-${crypto.randomUUID()}`,
  consoleAccess: true,
  destroyedSessions: [] as string[],
  bearerClaims: null as null | {
    tenantDirectoryId: string
    userId: string
    email: string
    idpType: string
    groups: string[]
  },
  bearerUpsertFailure: null as Error | null,
}

mock.module("#runtime-env", () => ({ ...realEnv, isSecureCookies: () => hookState.secureCookies }))

mock.module("drizzle-orm", () => ({
  ...realDrizzle,
  lt: (...a: unknown[]) => ({ op: "lt", a }),
  or: (...a: unknown[]) => ({ op: "or", a }),
  and: (...a: unknown[]) => ({ op: "and", a }),
  isNull: (...a: unknown[]) => ({ op: "isNull", a }),
  isNotNull: (...a: unknown[]) => ({ op: "isNotNull", a }),
  ne: (...a: unknown[]) => ({ op: "ne", a }),
  sql: (strings: TemplateStringsArray, ...values: unknown[]) => ({ strings, values }),
}))

mock.module("#lib/server/auto-provision.ts", () => ({ ensureTenant: async () => "tenant-1" }))
mock.module("#lib/server/enterprise-loader.ts", () => ({
  ...realEnterpriseLoader,
  loadEnterpriseOidcLogin: async () => ({
    verifyBearer: async () => {
      hookState.limiterLog.push("verify-bearer")
      if (hookState.bearerClaims) return hookState.bearerClaims
      throw new Error("not exercised in tests")
    },
  }),
}))
mock.module("#lib/server/idp-bearer-user.ts", () => ({
  upsertIdpBearerUser: async () => {
    if (hookState.bearerUpsertFailure) throw hookState.bearerUpsertFailure
  },
}))
mock.module("#lib/server/auth-mode.ts", () => ({ ssoEnvConfigured: () => hookState.sso }))
mock.module("#lib/server/session-auth-mode.ts", () => ({
  sessionForAuthMode: async <T>(session: T): Promise<T> => session,
}))

mock.module("#lib/server/session-store.ts", () => ({
  SessionStore: {
    get: async (id: string) => hookState.sessions.get(id) ?? null,
    destroy: async (id: string) => {
      hookState.destroyedSessions.push(id)
      hookState.sessions.delete(id)
    },
  },
}))
mock.module("#lib/server/console-access.ts", () => ({
  ConsoleAccess: {
    REFUSAL_CODE: "console_access_denied",
    REFUSAL_MESSAGE: "This account signs in to Ellmgate apps. It has no access to the management console.",
    REFUSAL_PAGE: "/login/app-account",
    allowedFor: async () => hookState.consoleAccess,
  },
}))

mock.module("#lib/server/rate-limiters.ts", () => ({
  selectRateLimiter: () => ({
    limiter: {
      consume: async (key: string) => {
        hookState.limiterLog.push(`principal:${key}`)
        return true
      },
      retryAfterSeconds: async () => 1,
    },
    name: "api",
  }),
  selectAddressLimiter: () => ({
    consume: async (key: string) => {
      hookState.limiterLog.push(`address:${key}`)
      hookState.addressAllowance -= 1
      return hookState.addressAllowance >= 0
    },
    retryAfterSeconds: async () => 7,
  }),
  addressRateLimitKey: (name: string, clientIp: string) => `${name}:ip:${clientIp}`,
  upgradeLimitersToRedis: async () => {},
  cleanupLimiters: () => {},
}))

mock.module("#lib/server/redis.ts", () => ({
  initRedis: async () => {},
  isRedisAvailable: () => false,
  getCommandClient: async () => null,
  getSubscriberClient: async () => null,
}))

mock.module("#lib/license-heartbeat.ts", () => ({ startLicenseHeartbeat: () => {} }))
mock.module("#lib/server/license-sync.ts", () => ({ syncAllStoredLicensesOnStartup: async () => {} }))
mock.module("#lib/version-checker.ts", () => ({ startVersionChecker: () => {} }))
mock.module("#lib/server/first-run-setup.ts", () => ({
  ...realFirstRunSetup,
  prepareFirstRunSetupCode: async () => {},
}))
mock.module("#lib/server/evaluations-lifecycle.ts", () => ({
  startEvaluationSchedulers: async () => {},
  seedDefaultEvalSuitesIfInstalled: async () => "edition_absent",
}))
mock.module("#lib/server/observability-lifecycle.ts", () => ({
  startObservabilityBackgroundJobs: async () => "edition_absent",
}))
mock.module("#lib/server/metric-rollup-scheduler.ts", () => ({ startMetricRollupScheduler: () => {} }))
mock.module("#lib/server/agent-registration.ts", () => ({ deleteStaleAgentRegistrations: async () => 0 }))
mock.module("#lib/server/gateway-request-log-purge.ts", () => ({ startGatewayRequestLogPurgeScheduler: () => {} }))
mock.module("#lib/server/observability-retention.ts", () => ({ startObservabilityRetentionScheduler: () => {} }))
mock.module("#lib/server/session-export/purge.ts", () => ({ startSessionExportPurgeScheduler: () => {} }))
mock.module("#lib/server/siem-export-scheduler.ts", () => ({ startSiemExportScheduler: () => {} }))
mock.module("#lib/server/models-dev.ts", () => ({ startModelsDevCatalogRefresh: () => {} }))
mock.module("#lib/server/auto-migrate.ts", () => ({ runAutoMigrations: async () => {} }))
const realGatewayUrlConfig = await import("#lib/server/gateway-url-config.ts")
mock.module("#lib/server/gateway-url-config.ts", () => ({
  ...realGatewayUrlConfig,
  requireGatewayUrl: () => "https://gateway.example.test",
}))
mock.module("#lib/server/kek-rotation.ts", () => ({ rewrapBuiltinDeks: async () => {} }))
mock.module("#lib/server/data-key-monitor.ts", () => ({ auditOverdueDataKeys: async () => {} }))
mock.module("#lib/server/identity-provider-store.ts", () => ({
  IdentityProviderStore: { refresh: async () => {}, ssoEnv: () => ({}) },
}))
mock.module("#lib/server/config-publisher.ts", () => ({
  ...realConfigPublisher,
  IDENTITY_PROVIDER_CHANGED_CHANNEL: "identity-provider:changed",
}))
mock.module("#lib/server/auth.ts", () => ({
  constantTimeEqual: (a: string, b: string) => a === b,
  auditAuthEvent: async () => undefined,
}))
mock.module("#lib/server/csrf-cookie-sync.ts", () => ({ ensureCsrfCookie: () => {} }))
mock.module("#lib/server/gateway-auth.ts", () => ({
  ...realGatewayAuth,
  presentsGatewayServiceToken: (request: Request) =>
    request.headers.get("Authorization") === `Bearer ${hookState.serviceToken}`,
}))
mock.module("@vindcom/admin-console-core", () => ({
  runWithBreakGlass: async (_active: boolean, fn: () => unknown) => fn(),
  assertConsoleDatabaseRoles: async () => {},
}))
mock.module("#lib/server/metric-collector.ts", () => ({ recordMetricSample: async () => {} }))
mock.module("#lib/server/branding-assets.ts", () => ({ readBrandingAsset: async () => hookState.brandingAsset }))
mock.module("#lib/server/integration-service-user.ts", () => ({
  ...realIntegrationServiceUser,
  INTEGRATION_AGENT_TYPE: "integration",
}))

export const { isGuardedPath, buildRateLimitKey, handleError, resolveRequestId, requiresCsrfCheck, handle } =
  await import("./hooks.server")
export const { logger } = await import("#lib/server/server-logger.ts")
export const { resetClientAddressNoticesForTest } = await import("#lib/server/client-address.ts")

export type LogLevel = "debug" | "info" | "warn" | "error"
export type LoggedCall = { level: LogLevel; message: string; context: Record<string, unknown> }
export const loggedCalls: LoggedCall[] = []
export const recordAt =
  (level: LogLevel) =>
  (message: string, context?: Record<string, unknown>): void => {
    loggedCalls.push({ level, message, context: context ?? {} })
  }
export const loggerSpies = [
  spyOn(logger, "debug").mockImplementation(recordAt("debug")),
  spyOn(logger, "info").mockImplementation(recordAt("info")),
  spyOn(logger, "warn").mockImplementation(recordAt("warn")),
  spyOn(logger, "error").mockImplementation(recordAt("error")),
]

beforeAll(() => {
  loggedCalls.length = 0
})

afterAll(() => {
  for (const spy of loggerSpies) spy.mockRestore()
})

export type HandleInput = Parameters<typeof handle>[0]
export type ResolveFn = HandleInput["resolve"]

export const VALID_SESSION_ID = "s".repeat(43)
export const VALID_CSRF = "csrf-token-value-0123456789"

export function fakeCookies(values: Record<string, string>) {
  return {
    get: (name: string) => values[name],
    getAll: () => Object.entries(values).map(([name, value]) => ({ name, value })),
    set: () => {},
    delete: () => {},
    serialize: () => "",
  }
}

export function makeEvent(input: {
  path: string
  method?: string
  headers?: Record<string, string>
  cookies?: Record<string, string>
  clientAddress?: () => string
  socketAddress?: string
  isDataRequest?: boolean
  fetchSite?: string | null
}) {
  const fetchSite = input.fetchSite === undefined ? "same-origin" : input.fetchSite
  const request = new Request(`http://localhost${input.path}`, {
    method: input.method ?? "GET",
    headers: { ...(fetchSite === null ? {} : { "sec-fetch-site": fetchSite }), ...(input.headers ?? {}) },
  })
  return {
    url: new URL(request.url),
    request,
    cookies: fakeCookies(input.cookies ?? {}),
    locals: {},
    route: { id: input.path },
    params: {},
    getClientAddress: input.clientAddress ?? (() => "203.0.113.7"),
    platform:
      input.socketAddress === undefined ? undefined : { req: { socket: { remoteAddress: input.socketAddress } } },
    setHeaders: () => {},
    isDataRequest: input.isDataRequest ?? false,
    isSubRequest: false,
  }
}

export type CountingResolve = ResolveFn & { calls: number }

export function htmlResolve(init?: ResponseInit): CountingResolve {
  const fn: CountingResolve = Object.assign(
    async () => {
      fn.calls += 1
      return new Response("<html>ok</html>", { status: 200, headers: { "Content-Type": "text/html" }, ...init })
    },
    { calls: 0 },
  )
  return fn
}

export async function runHandle(
  event: ReturnType<typeof makeEvent>,
  resolve: ResolveFn = htmlResolve(),
): Promise<Response> {
  return handle({ event, resolve } as unknown as HandleInput)
}

export function withValidSession(): void {
  hookState.sessions.set(VALID_SESSION_ID, { tenantId: "tenant-1", userId: "user-1", csrfToken: VALID_CSRF })
}
