import { nowMs } from "@vindcom/admin-console-core/clock"
import "#lib/server/hydrate-process-env.ts"
import type { Handle, HandleServerError } from "@sveltejs/kit/hooks"
import { building } from "$app/env"
import { extname } from "node:path"
import { db } from "#db"
import { isSecureCookies } from "#runtime-env"
import { ensureTenant } from "#lib/server/auto-provision.ts"
import { upsertIdpBearerUser } from "#lib/server/idp-bearer-user.ts"
import { isReservedHumanIdentity } from "#lib/server/service-principal.ts"
import { loadEnterpriseOidcLogin } from "#lib/server/enterprise-loader.ts"
import { ssoEnvConfigured } from "#lib/server/auth-mode.ts"
import { SessionStore } from "#lib/server/session-store.ts"
import { sessionForAuthMode } from "#lib/server/session-auth-mode.ts"
import { sql } from "drizzle-orm"
import {
  addressRateLimitKey,
  selectAddressLimiter,
  selectRateLimiter,
  upgradeLimitersToRedis,
} from "#lib/server/rate-limiters.ts"
import { isRedisAvailable, getCommandClient } from "#lib/server/redis.ts"
import { IdentityProviderStore } from "#lib/server/identity-provider-store.ts"
import { constantTimeEqual } from "#lib/server/auth.ts"
import { ensureCsrfCookie } from "#lib/server/csrf-cookie-sync.ts"
import { runWithBreakGlass } from "@vindcom/admin-console-core"
import { createHash } from "node:crypto"
import { logger, runWithRequestContext } from "#lib/server/server-logger.ts"
import { recordMetricSample } from "#lib/server/metric-collector.ts"
import { redactUrlQuery, type LogContext } from "@ellmgate-ai/util/structured-logger"
import { readBrandingAsset } from "#lib/server/branding-assets.ts"
import { runBootMigrations, runStartupTasks, startBackgroundJobs } from "#lib/server/startup-tasks.ts"
import { REQUEST_ID_HEADER, isRequestId, uuidV7 } from "@vindcom/platform-core/http/request-id"
import { assertE2eWikiFixtureBootSafe } from "#lib/server/e2e-wiki-fixture.ts"
import { configuredAdditionalOrigins } from "#lib/server/configured-origins.ts"
import { loopbackWebuiOrigins } from "#lib/server/loopback-webui-origins.ts"
import { apiErrorResponse } from "#lib/server/api-utils.ts"
import { testDeviceOutage } from "#lib/server/test-device-outage.ts"
import { houseErrorResponse } from "#lib/server/error-envelope-http.ts"
import {
  decideRequestPath,
  isGuardedPath,
  isInternalPath,
  requiresCsrfCheck,
  requiresNoStore,
  routedPathOf,
} from "#lib/server/request-path.ts"
import { presentsGatewayServiceToken } from "#lib/server/gateway-auth.ts"
import { presentedBearer } from "#lib/server/bearer.ts"
import { PasswordChangeGate } from "#lib/server/password-change-gate.ts"
import { ConsoleSessionGate } from "#lib/server/console-session-gate.ts"
import { ConsoleAccess } from "#lib/server/console-access.ts"
import { ChallengeCors } from "#lib/server/authorization-challenge/challenge-cors.ts"
import { CrossSiteRequestPolicy } from "#lib/server/cross-site-request-policy.ts"
import {
  UNKNOWN_CLIENT_ADDRESS,
  bindRequestClientAddress,
  clientAddressOf,
  notePeerAddress,
  noteSocketFallback,
  noteUnknownClientAddress,
  socketFallbackAllowed,
} from "#lib/server/client-address.ts"
import { csrfCookieName, sessionCookieName } from "#lib/server/session-cookies.ts"
import { HSTS_HEADER, SECURITY_HEADERS, withBaselineHeaders } from "#lib/server/baseline-headers.ts"
import { OidcToken } from "@vindcom/enterprise-core/oidc/token-validation"
import { ReservedGroups } from "@vindcom/platform-core/security/reserved-groups"

export { isGuardedPath, requiresCsrfCheck }

OidcToken.bindWarningLogger(logger)

if (!building) {
  assertE2eWikiFixtureBootSafe()
  await runBootMigrations()
}
await runStartupTasks()
startBackgroundJobs()

type HealthStatus = "ok" | "degraded" | "error"

interface HealthCache {
  status: HealthStatus
  checkedAt: number
}

let healthCache: HealthCache | null = null
const HEALTH_CACHE_TTL_MS = 30_000

async function getSystemHealth(): Promise<HealthStatus> {
  if (healthCache && Date.now() - healthCache.checkedAt < HEALTH_CACHE_TTL_MS) {
    return healthCache.status
  }

  let dbUp = false
  let redisUp = false

  try {
    await db().execute(sql`SELECT 1`)
    dbUp = true
  } catch {}

  try {
    if (isRedisAvailable()) {
      const client = await getCommandClient()
      if (client) {
        await client.ping()
        redisUp = true
      }
    }
  } catch {}

  let status: HealthStatus = "error"
  if (dbUp && redisUp) {
    status = "ok"
  } else if (dbUp || redisUp) {
    status = "degraded"
  }
  healthCache = { status, checkedAt: Date.now() }
  return status
}

const BRANDING_PREFIX = "/assets/branding/"
const VALID_FILENAME = /^[a-zA-Z0-9](?:[a-zA-Z0-9.-]*[a-zA-Z0-9])?$/
const MIME_TYPES: Record<string, string> = {
  ".ico": "image/x-icon",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".webp": "image/webp",
}

function getAllowedOrigin(request: Request): string {
  const origin = request.headers.get("Origin")
  if (!origin || origin === "null") return ""

  const envConfig = process.env.ADMIN_CONSOLE_URL ?? ""
  const allowed = [envConfig, "tauri://localhost", ...configuredAdditionalOrigins(), ...loopbackWebuiOrigins(envConfig)]
  if (process.env.NODE_ENV === "development") {
    allowed.push(
      "http://localhost:1420",
      "http://localhost:3000",
      "http://localhost:5173",
      "http://localhost:4455",
      "http://127.0.0.1:4455",
    )
  }

  return allowed.includes(origin) ? origin : ""
}

function buildCorsHeaders(request: Request): Record<string, string> {
  if (ChallengeCors.applies(routedPathOf(request) ?? "")) return ChallengeCors.headers(request)
  const allowedOrigin = getAllowedOrigin(request)
  const headers: Record<string, string> = {
    "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE, HEAD, OPTIONS",
    "Access-Control-Allow-Headers":
      "Content-Type, Authorization, If-None-Match, x-csrf-token, x-request-id, x-ellmgate-client, x-ellmgate-config-nonce",
    "Access-Control-Expose-Headers": "ETag, x-request-id, x-ellmgate-error-code, x-ellmgate-config-signature",
    "Access-Control-Max-Age": "7200",
    Vary: "Origin",
  }
  return allowedOrigin ? { ...headers, "Access-Control-Allow-Origin": allowedOrigin } : headers
}

function rateLimitedResponse(request: Request, retryAfter: number): Response {
  return apiErrorResponse(
    { status: 429, code: "rate_limited", message: "Rate limit exceeded", retryAfterSeconds: retryAfter },
    buildCorsHeaders(request),
  )
}

const INTERNAL_GATEWAY_PREFIX = "/internal/v1/gateway/"

function isGatewayServiceCall(request: Request, pathname: string): boolean {
  return pathname.startsWith(INTERNAL_GATEWAY_PREFIX) && presentsGatewayServiceToken(request)
}

async function addressRateLimited(request: Request, pathname: string, clientIp: string): Promise<Response | null> {
  if (isGatewayServiceCall(request, pathname)) return null
  const { name } = selectRateLimiter(pathname)
  const key = addressRateLimitKey(name, clientIp)
  const limiter = selectAddressLimiter(name)
  if (await limiter.consume(key)) return null
  return rateLimitedResponse(request, await limiter.retryAfterSeconds(key))
}

function jsonErrorResponse(request: Request, status: number, message: string, code?: string): Response {
  return apiErrorResponse({ status, message, code }, buildCorsHeaders(request))
}

export function crossSiteRefusal(event: Parameters<Handle>[0]["event"], pathname: string): Response | null {
  const verdict = CrossSiteRequestPolicy.decide({
    method: event.request.method,
    pathname,
    secFetchSite: event.request.headers.get("sec-fetch-site"),
    origin: event.request.headers.get("origin"),
    selfOrigins: CrossSiteRequestPolicy.selfOrigins(process.env.ADMIN_CONSOLE_URL, event.url.origin),
    hasConsoleCookie: [sessionCookieName(), csrfCookieName()].some((name) => event.cookies.get(name) !== undefined),
  })
  if (verdict.kind === "allow") return null
  logger.warn("access_control.cross_site_request_refused", {
    method: event.request.method,
    path: redactUrlQuery(pathname),
    reason: verdict.reason,
  })
  const refused = jsonErrorResponse(event.request, 403, CrossSiteRequestPolicy.MESSAGE, CrossSiteRequestPolicy.CODE)
  refused.headers.set("Cache-Control", "no-store")
  return refused
}

async function forcedPasswordChangeRedirect(
  event: Parameters<Handle>[0]["event"],
  pathname: string,
): Promise<Response | null> {
  if (event.isDataRequest) return null
  const target = PasswordChangeGate.pageRedirect(pathname)
  const sessionCookie = event.cookies.get(sessionCookieName())
  if (!target || !sessionCookie) return null
  const session = await sessionForAuthMode(await SessionStore.get(sessionCookie))
  if (!session?.passwordChangeRequired) return null
  return new Response(null, {
    status: 303,
    headers: { ...SECURITY_HEADERS, Location: target, "Cache-Control": "no-store" },
  })
}

export function buildRateLimitKey(input: {
  limiterName: string
  sessionCookieValue: string | undefined
  bearerToken: string | null
  clientIp: string
}): string {
  const bucketPrefix = input.sessionCookieValue ? "s:" : input.bearerToken ? "b:" : "a:"
  const principal =
    input.sessionCookieValue ??
    (input.bearerToken ? createHash("sha256").update(input.bearerToken).digest("hex").slice(0, 12) : "anon")
  return `${input.limiterName}:${bucketPrefix}${principal}:${input.clientIp}`
}

export function resolveRequestId(request: Request): string {
  const incoming = request.headers.get(REQUEST_ID_HEADER)?.trim()
  return incoming && isRequestId(incoming) ? incoming : uuidV7()
}

function resolveEventClientAddress(event: Parameters<Handle>[0]["event"], pathname: string): string {
  const addressHeader = process.env.ADDRESS_HEADER
  const socketAddress = socketFallbackAllowed(addressHeader, event.request.headers, pathname)
    ? () => event.platform?.req?.socket?.remoteAddress
    : undefined
  const onFallback = addressHeader?.trim() ? () => noteSocketFallback() : undefined
  return clientAddressOf(() => event.getClientAddress(), socketAddress, onFallback)
}

function requestLogContext(tenantId: string | undefined, subject: string | undefined): LogContext {
  return {
    ...(tenantId ? { tenantId } : {}),
    ...(subject ? { userId: subject.slice(0, 255) } : {}),
  }
}

export async function handle(input: Parameters<Handle>[0]): Promise<Response> {
  const response = await handleRequest(input)
  return withBaselineHeaders(response, { requestId: input.event.locals.requestId, hsts: isSecureCookies() })
}

async function handleRequest({ event, resolve }: Parameters<Handle>[0]): Promise<Response> {
  const requestId = resolveRequestId(event.request)
  event.locals.requestId = requestId

  return runWithRequestContext(requestId, async () => {
    const pathDecision = decideRequestPath(event.url.pathname)
    if (pathDecision.kind === "reject") {
      return jsonErrorResponse(event.request, pathDecision.status, pathDecision.error)
    }
    const pathname = pathDecision.pathname
    const outage = testDeviceOutage(pathname)
    if (outage) return outage
    const clientIp = resolveEventClientAddress(event, pathname)
    event.locals.clientAddress = clientIp
    bindRequestClientAddress(event.request, clientIp)
    notePeerAddress(clientIp, process.env.ADDRESS_HEADER)

    const crossSite = crossSiteRefusal(event, pathname)
    if (crossSite) return crossSite

    await upgradeLimitersToRedis()

    const rootFaviconPaths: Record<string, string> = {
      "/favicon.ico": "favicon.ico",
      "/favicon.svg": "favicon.svg",
      "/apple-touch-icon.png": "apple-touch-icon.png",
    }
    const rootFavicon = rootFaviconPaths[pathname]
    if (rootFavicon) {
      const data = await readBrandingAsset(rootFavicon)
      if (!data) {
        return new Response("Not found", { status: 404 })
      }
      const ext = extname(rootFavicon).toLowerCase()
      return new Response(new Uint8Array(data), {
        headers: {
          "Content-Type": MIME_TYPES[ext] ?? "application/octet-stream",
          "Cache-Control": "public, max-age=3600",
          ...SECURITY_HEADERS,
        },
      })
    }

    if (pathname.startsWith(BRANDING_PREFIX)) {
      const filename = pathname.slice(BRANDING_PREFIX.length)
      if (!filename || !VALID_FILENAME.test(filename)) {
        return new Response("Not found", { status: 404 })
      }
      const ext = extname(filename).toLowerCase()
      const contentType = MIME_TYPES[ext]
      if (!contentType) {
        return new Response("Not found", { status: 404 })
      }
      const data = await readBrandingAsset(filename)
      if (!data) {
        return new Response("Not found", { status: 404 })
      }
      return new Response(new Uint8Array(data), {
        headers: {
          "Content-Type": contentType,
          "Cache-Control": "public, max-age=3600",
          ...SECURITY_HEADERS,
        },
      })
    }

    const guardedPath = isGuardedPath(pathname)
    const cookieFree = CrossSiteRequestPolicy.isCookieFreeEndpoint(pathname)
    let requestSubject: string | undefined
    let browserSessionValid = false
    const isStatusEndpoint = pathname === "/health" || pathname === "/ready"
    if (guardedPath && !isStatusEndpoint && clientIp === UNKNOWN_CLIENT_ADDRESS) {
      noteUnknownClientAddress()
      return jsonErrorResponse(event.request, 503, "Service unavailable", "client_address_unavailable")
    }
    if (guardedPath && !isStatusEndpoint && event.request.method !== "OPTIONS") {
      const limited = await addressRateLimited(event.request, pathname, clientIp)
      if (limited) return limited
    }

    if (guardedPath && !isInternalPath(pathname)) {
      const rawToken = presentedBearer(event.request)
      if (rawToken) {
        const looksLikeJwt = !rawToken.includes(":") && rawToken.split(".").length === 3
        if (looksLikeJwt && ssoEnvConfigured())
          try {
            const oidc = await loadEnterpriseOidcLogin()
            const claims = await oidc.verifyBearer({
              env: IdentityProviderStore.ssoEnv(),
              token: rawToken,
              clockSkewToleranceSecs: 30,
              nowMs: nowMs(),
            })

            const directoryId = claims.tenantDirectoryId
            const userId = claims.userId
            const email = claims.email
            const displayName = claims.displayName ?? email.split("@")[0] ?? "User"
            const groups = ReservedGroups.withoutReserved(claims.groups)

            if (directoryId && !isReservedHumanIdentity(userId)) {
              const dbTenantId = await ensureTenant(directoryId, claims.idpType, groups, userId ?? null)
              event.locals.tenantId = dbTenantId
              requestSubject = userId ?? undefined

              if (userId) {
                try {
                  await upsertIdpBearerUser({
                    tenantId: dbTenantId,
                    subject: userId,
                    email,
                    displayName,
                    groups,
                  })
                } catch (upsertError) {
                  logger.warn("bearer user provisioning failed", {
                    event: "bearer_user_upsert_failed",
                    path: pathname,
                    tenantId: dbTenantId,
                    error: upsertError,
                  })
                }
              }
            }
          } catch (err) {
            logger.debug("bearer auto-provision skipped", {
              path: pathname,
              error: err,
            })
          }
      }
    }

    if (event.request.method === "OPTIONS" && guardedPath) {
      return new Response(null, { status: 204, headers: buildCorsHeaders(event.request) })
    }

    if (guardedPath && !isStatusEndpoint) {
      const sessionCookieValue = cookieFree ? undefined : event.cookies.get(sessionCookieName())
      const bearerToken = presentedBearer(event.request)

      const { limiter, name: limiterName } = selectRateLimiter(pathname)
      const rateLimitKey = buildRateLimitKey({ limiterName, sessionCookieValue, bearerToken, clientIp })

      const allowed = await limiter.consume(rateLimitKey)
      if (!allowed) {
        return rateLimitedResponse(event.request, await limiter.retryAfterSeconds(rateLimitKey))
      }
    }

    const consoleGate = await ConsoleSessionGate.check({
      request: event.request,
      cookies: event.cookies,
      pathname,
      guardedPath,
      isDataRequest: event.isDataRequest,
    })
    if (consoleGate === "refuse_api") {
      return jsonErrorResponse(event.request, 403, ConsoleAccess.REFUSAL_MESSAGE, ConsoleAccess.REFUSAL_CODE)
    }
    if (consoleGate === "refuse_page") {
      return new Response(null, {
        status: 303,
        headers: { ...SECURITY_HEADERS, Location: ConsoleAccess.REFUSAL_PAGE, "Cache-Control": "no-store" },
      })
    }

    if (requiresCsrfCheck(pathname, event.request.method)) {
      const sessionCookie = event.cookies.get(sessionCookieName())
      if (sessionCookie) {
        const session = await sessionForAuthMode(await SessionStore.get(sessionCookie))
        if (!session) {
          return jsonErrorResponse(event.request, 401, "Session expired", "session_expired")
        }

        ensureCsrfCookie(event.cookies, session)

        const csrfHeader = event.request.headers.get("x-csrf-token")
        if (!csrfHeader) {
          return jsonErrorResponse(event.request, 403, "CSRF token required", "csrf_required")
        }

        event.locals.tenantId = session.tenantId
        requestSubject = session.userId
        if (!constantTimeEqual(csrfHeader, session.csrfToken)) {
          return jsonErrorResponse(event.request, 403, "CSRF validation failed", "csrf_invalid")
        }
      }
    }

    if (guardedPath && !isStatusEndpoint && !cookieFree) {
      const sessionCookie = event.cookies.get(sessionCookieName())
      if (sessionCookie) {
        const session = await sessionForAuthMode(await SessionStore.get(sessionCookie))
        if (session) {
          browserSessionValid = true
          if (!event.locals.tenantId) {
            event.locals.tenantId = session.tenantId
          }
          requestSubject = requestSubject ?? session.userId
          if (typeof session.rlsBypassUntil === "number" && nowMs() < session.rlsBypassUntil) {
            event.locals.rlsBypassActive = true
            event.locals.rlsBypassUntil = session.rlsBypassUntil
          }
        }
      }
    }

    if (!guardedPath) {
      const forcedChange = await forcedPasswordChangeRedirect(event, pathname)
      if (forcedChange) return forcedChange
    }

    const buildResponse = async (): Promise<Response> => {
      const response = await resolve(event)
      const headers = new Headers(response.headers)

      for (const [k, v] of Object.entries(SECURITY_HEADERS)) {
        headers.set(k, v)
      }
      if (isSecureCookies()) {
        headers.set("Strict-Transport-Security", HSTS_HEADER)
      }

      if (guardedPath) {
        const corsHeaders = buildCorsHeaders(event.request)
        for (const [k, v] of Object.entries(corsHeaders)) {
          headers.set(k, v)
        }
      }
      if (browserSessionValid) {
        headers.set("x-ellmgate-system-health", await getSystemHealth())
      }

      if (
        requiresNoStore({
          guardedPath,
          method: event.request.method,
          hasSessionCookie: Boolean(event.cookies.get(sessionCookieName())),
        })
      ) {
        headers.set("Cache-Control", "no-store")
      }

      headers.set("x-request-id", requestId)

      return houseErrorResponse(
        pathname,
        new Response(response.body, {
          status: response.status,
          statusText: response.statusText,
          headers,
        }),
        requestId,
        event.request.headers.has("authorization"),
      )
    }

    const recordRequestMetrics = (response: Response, durationMs: number): void => {
      if (!guardedPath || isStatusEndpoint) return

      logger.info("http request", {
        method: event.request.method,
        path: redactUrlQuery(pathname),
        status: response.status,
        durationMs,
        requestId,
      })
      void recordMetricSample({
        tenantId: event.locals.tenantId ?? null,
        serviceName: "admin-console",
        metricName: "http_requests_total",
        labels: { route: event.route.id ?? "unmatched", status: String(response.status), method: event.request.method },
        value: 1,
      })
      void recordMetricSample({
        tenantId: event.locals.tenantId ?? null,
        serviceName: "admin-console",
        metricName: "http_request_duration_ms",
        labels: { route: event.route.id ?? "unmatched", method: event.request.method },
        value: durationMs,
      })
      if (response.status >= 500) {
        void recordMetricSample({
          tenantId: event.locals.tenantId ?? null,
          serviceName: "admin-console",
          metricName: "http_request_errors_total",
          labels: { route: event.route.id ?? "unmatched", status: String(response.status) },
          value: 1,
        })
      }
    }

    const runHandler = async (): Promise<{ response: Response; durationMs: number }> => {
      const startedAt = Date.now()
      const response = await buildResponse()
      return { response, durationMs: Date.now() - startedAt }
    }

    return logger.runWithContext(requestLogContext(event.locals.tenantId, requestSubject), async () => {
      const result = event.locals.rlsBypassActive ? await runWithBreakGlass(true, runHandler) : await runHandler()
      recordRequestMetrics(result.response, result.durationMs)
      return result.response
    })
  })
}

type CaughtServerError = Parameters<HandleServerError>[0]

function caughtStatus(input: CaughtServerError): number {
  return input.kind === "unknown" ? 500 : input.error.status
}

function logCaughtError(input: CaughtServerError, status: number): void {
  const context = {
    route: input.event.route.id ?? "unmatched",
    method: input.event.request.method,
    status,
    kind: input.kind,
    requestId: input.event.locals.requestId,
  }
  if (input.kind === "unknown") {
    logger.error("unhandled server error", { ...context, error: input.error })
  } else if (status >= 500) {
    logger.error("server request error", context)
  } else if (input.kind === "framework") {
    logger.debug("framework request error", context)
  } else {
    logger.info("expected request error", context)
  }
}

export function handleError(input: CaughtServerError): { requestId: string } | undefined {
  logCaughtError(input, caughtStatus(input))
  const requestId = input.event.locals.requestId
  return requestId ? { requestId } : undefined
}
