import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { z } from "zod"
import { createHash, randomBytes } from "node:crypto"
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { createScratchDir, removeScratchDir, type ScratchDir } from "@vindcom/platform-core/testing/scratch-dir"
import { createConnection } from "node:net"
import Redis from "ioredis"
import { createRedisStore } from "#lib/server/redis-rate-limit-store.ts"
import {
  createScratchDatabase,
  scratchDatabaseName,
  scratchPostgresAvailable,
  type ScratchDatabase,
} from "#lib/server/scratch-postgres.test-fixture.ts"
import {
  BOOT_TIMEOUT_MS,
  BUILD_TIMEOUT_MS,
  buildProductionBundle,
  cookieNamed,
  declaredRuntimeDependencies,
  externalPackages,
  randomClientAddress,
  provisionAppRole,
  randomEncryptionKey,
  runtimeImports,
  setCookies,
  type AppRole,
  startBuiltServer,
  type BuiltServer,
  type CookieMode,
  type ParsedSetCookie,
} from "./built-server.test-support"

const REDIS_URL = process.env.REDIS_URL?.trim() || "redis://127.0.0.1:6379"
const SNAPSHOT_OUT = process.env.BUILT_SERVER_HEADER_SNAPSHOT?.trim() ?? ""
const SESSION_MAX_AGE = String(8 * 60 * 60)
const OWNER_EMAIL = `owner-${randomBytes(4).toString("hex")}@example.test`
const OWNER_PASSWORD = `Pw-${randomBytes(18).toString("base64url")}`
const SETUP_CODE = randomBytes(24).toString("hex")
const HOSTILE_ORIGIN = "https://attacker.example"
const NON_HTTP_ADDITIONAL_ORIGINS = "tauri://localhost,vscode-webview://abc123,app://bundle,null"

async function redisReachable(): Promise<boolean> {
  try {
    const url = new URL(REDIS_URL)
    if (!["localhost", "127.0.0.1"].includes(url.hostname)) return false
    return await new Promise<boolean>((resolve) => {
      const socket = createConnection({ host: url.hostname, port: Number(url.port || 6379) })
      socket.setTimeout(2_000)
      socket.once("connect", () => {
        socket.destroy()
        resolve(true)
      })
      socket.once("timeout", () => {
        socket.destroy()
        resolve(false)
      })
      socket.once("error", () => resolve(false))
    })
  } catch {
    return false
  }
}

const available = (await scratchPostgresAvailable()) && (await redisReachable())
if (!available)
  console.warn("[built-server headers] skipped: needs a local throwaway Postgres test DATABASE_URL and Redis")

let scratch: ScratchDatabase | undefined
let appRole: AppRole | undefined
const encryptionKey = randomEncryptionKey()
const snapshot: Record<string, unknown> = {}

function secrets(): string[] {
  const list = [encryptionKey, OWNER_PASSWORD, SETUP_CODE]
  if (scratch) {
    const url = new URL(scratch.url)
    list.push(scratch.url, url.password, decodeURIComponent(url.password))
  }
  if (appRole) list.push(appRole.url, appRole.password)
  return list
}

type Session = {
  readonly session: string
  readonly csrf: string
  readonly mode: CookieMode
  readonly cookies: readonly ParsedSetCookie[]
}

function cookieNames(mode: CookieMode): { readonly session: string; readonly csrf: string } {
  return mode === "secure"
    ? { session: "__Host-session", csrf: "__Host-csrf" }
    : { session: "__session", csrf: "__csrf" }
}

function cookieHeader(values: Record<string, string>): string {
  return Object.entries(values)
    .map(([name, value]) => `${name}=${value}`)
    .join("; ")
}

function request(
  server: BuiltServer,
  path: string,
  init: { method?: string; headers?: Record<string, string>; body?: string | Uint8Array } = {},
): Promise<Response> {
  return fetch(`${server.origin}${path}`, {
    method: init.method ?? "GET",
    redirect: "manual",
    headers: { "X-Forwarded-For": randomClientAddress(), "X-Forwarded-Proto": server.forwardedProto, ...init.headers },
    body: init.body,
  })
}

const SetupStatus = z.object({ data: z.object({ available: z.boolean(), completed: z.boolean() }) })
const SetupCompleted = z.object({ data: z.object({ recoveryPending: z.boolean() }) })

async function ensureOwner(server: BuiltServer): Promise<void> {
  const status = SetupStatus.parse(await (await request(server, "/api/v1/setup")).json()).data
  if (status.completed) return
  const response = await request(server, "/api/v1/setup", {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: server.publicOrigin },
    body: JSON.stringify({ email: OWNER_EMAIL, password: OWNER_PASSWORD, setupCode: SETUP_CODE }),
  })
  if (response.status !== 200) throw new Error(`owner setup failed with ${response.status}`)
  SetupCompleted.parse(await response.json())
}

async function resetOwnerSignInBudget(): Promise<void> {
  const redis = new Redis(REDIS_URL, { lazyConnect: true, maxRetriesPerRequest: 1 })
  try {
    await redis.connect()
    await createRedisStore(redis).delete(`pwg:user:${OWNER_EMAIL.toLowerCase()}`)
  } finally {
    redis.disconnect()
  }
}

async function login(server: BuiltServer, prior?: string): Promise<Session & { readonly response: Response }> {
  await resetOwnerSignInBudget()
  const response = await request(server, "/api/v1/browser-sessions", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: server.publicOrigin,
      ...(prior ? { Cookie: cookieHeader({ [cookieNames(server.mode).session]: prior }) } : {}),
    },
    body: JSON.stringify({ grant: "password", email: OWNER_EMAIL, password: OWNER_PASSWORD }),
  })
  const cookies = setCookies(response)
  return {
    response,
    cookies,
    mode: server.mode,
    session: cookieNamed(cookies, cookieNames(server.mode).session, "/").value,
    csrf: cookieNamed(cookies, cookieNames(server.mode).csrf, "/").value,
  }
}

function authed(session: Session, extra: Record<string, string> = {}): Record<string, string> {
  const names = cookieNames(session.mode)
  return { Cookie: cookieHeader({ [names.session]: session.session, [names.csrf]: session.csrf }), ...extra }
}

function expectModeFlags(cookie: ParsedSetCookie, mode: CookieMode): void {
  expect(cookie.attributes.has("domain")).toBe(false)
  if (mode === "secure") {
    expect(cookie.attributes.get("secure")).toBe(true)
    expect(String(cookie.attributes.get("samesite")).toLowerCase()).toBe("lax")
  } else {
    expect(cookie.attributes.has("secure")).toBe(false)
    expect(String(cookie.attributes.get("samesite")).toLowerCase()).toBe("strict")
  }
}

function expectDeletion(cookie: ParsedSetCookie, mode: CookieMode): void {
  expect(cookie.value).toBe("")
  expect(cookie.attributes.get("max-age")).toBe("0")
  expectModeFlags(cookie, mode)
}

function cspNonce(header: string): string {
  const match = /script-src [^;]*'nonce-([A-Za-z0-9+/=_-]+)'/.exec(header)
  if (!match?.[1]) throw new Error("no script-src nonce in the CSP header")
  return match[1]
}

function inlineScriptNonces(html: string): string[] {
  return [...html.matchAll(/<script(?![^>]*\ssrc=)([^>]*)>/g)].map(
    (match) => /\snonce="([^"]*)"/.exec(match[1] ?? "")?.[1] ?? "",
  )
}

const VOLATILE_HEADERS = new Set(["date", "x-request-id", "etag", "content-length", "keep-alive", "connection"])

function linkSummary(value: string): string {
  const rels = value.split(",").map((entry) => /rel="?([a-z]+)"?/.exec(entry)?.[1] ?? "unknown")
  return [...new Set(rels)].sort().join(", ")
}

function normalisedHeaders(response: Response): Record<string, string | string[]> {
  const out: Record<string, string | string[]> = {}
  response.headers.forEach((value, name) => {
    if (VOLATILE_HEADERS.has(name) || name === "set-cookie") return
    const portless = value.replace(/127\.0\.0\.1:\d+/g, "127.0.0.1:<port>")
    if (name === "link") out[name] = linkSummary(portless)
    else if (name === "content-security-policy") out[name] = portless.replace(/'nonce-[^']+'/g, "'nonce-<nonce>'")
    else out[name] = portless
  })
  const cookies = response.headers.getSetCookie().map((raw) => raw.replace(/^([^=]+)=[^;]+/, "$1=<value>"))
  if (cookies.length > 0) out["set-cookie"] = cookies
  return out
}

function record(mode: CookieMode, probe: string, response: Response): void {
  snapshot[`${mode} ${probe}`] = { status: response.status, headers: normalisedHeaders(response) }
}

beforeAll(async () => {
  if (!available) return
  scratch = await createScratchDatabase(scratchDatabaseName("built_server"), () => true)
  appRole = await provisionAppRole({ scratchUrl: scratch.url, scratchSql: scratch.sql })
  await buildProductionBundle(secrets())
}, BUILD_TIMEOUT_MS)

afterAll(async () => {
  if (SNAPSHOT_OUT && Object.keys(snapshot).length > 0) {
    writeFileSync(SNAPSHOT_OUT, `${JSON.stringify(snapshot, null, 2)}\n`)
  }
  await scratch?.drop()
  await appRole?.drop()
}, 60_000)

describe("externalPackages", () => {
  test("reads static, side-effect and dynamic imports and ignores builtins, relatives and comments", () => {
    const source = [
      'import postgres from "postgres"',
      "import '@node-rs/argon2';",
      'import { a } from "@scope/pkg/sub/path"',
      'export { b } from "dotenv"',
      'import fs from "fs"',
      'import { x } from "node:path"',
      'import { y } from "./local.js"',
      "const m = await import('ioredis')",
      "/** @returns {import('polka').Middleware} */",
      "// import 'commented-out'",
    ].join("\n")
    expect(externalPackages(source)).toEqual(["@node-rs/argon2", "@scope/pkg", "dotenv", "ioredis", "postgres"])
  })
})

describe.skipIf(!available)("production bundle runtime imports", () => {
  test(
    "the build output and server.js import exactly the declared runtime dependencies",
    () => {
      expect(runtimeImports()).toEqual(declaredRuntimeDependencies())
    },
    BOOT_TIMEOUT_MS,
  )
})

for (const mode of ["insecure", "secure"] as const) {
  describe.skipIf(!available)(`built adapter-node server under Bun (SECURE_COOKIES=${mode === "secure"})`, () => {
    let server: BuiltServer | undefined

    function live(): BuiltServer {
      if (!server) throw new Error("server not started")
      return server
    }

    beforeAll(async () => {
      if (!appRole) throw new Error("application role missing")
      server = await startBuiltServer({
        mode,
        databaseUrl: appRole.url,
        redisUrl: REDIS_URL,
        encryptionKey,
        secrets: secrets(),
        extraEnv: { ADDITIONAL_CORS_ORIGINS: NON_HTTP_ADDITIONAL_ORIGINS, ADMIN_SETUP_TOKEN: SETUP_CODE },
      })
      await ensureOwner(server)
    }, BOOT_TIMEOUT_MS + 60_000)

    afterAll(async () => {
      await server?.stop()
    }, 30_000)

    test("health answers 200 with no-store", async () => {
      const response = await request(live(), "/health")
      record(mode, "GET /health", response)
      expect(response.status).toBe(200)
      expect(response.headers.get("cache-control")).toBe("no-store")
    })

    test("local login sets the session and CSRF cookies with exact attributes", async () => {
      const result = await login(live())
      record(mode, "POST /api/v1/browser-sessions", result.response)
      expect(result.response.status).toBe(201)
      expect(result.response.headers.get("cache-control")).toBe("no-store")

      const session = cookieNamed(result.cookies, cookieNames(mode).session, "/")
      expect(session.value).toMatch(/^[A-Za-z0-9_-]{32,}$/)
      expect(session.attributes.get("httponly")).toBe(true)
      expect(session.attributes.get("max-age")).toBe(SESSION_MAX_AGE)
      expectModeFlags(session, mode)

      const csrf = cookieNamed(result.cookies, cookieNames(mode).csrf, "/")
      expect(csrf.value.length).toBeGreaterThanOrEqual(32)
      expect(csrf.attributes.has("httponly")).toBe(false)
      expect(csrf.attributes.get("max-age")).toBe(SESSION_MAX_AGE)
      expectModeFlags(csrf, mode)

      expect(result.cookies.map((cookie) => cookie.name).sort()).toEqual(
        [cookieNames(mode).csrf, cookieNames(mode).session].sort(),
      )
    })

    test("the session is read only under this mode's cookie name, never the other one", async () => {
      const session = await login(live())
      const other = mode === "secure" ? "__session" : "__Host-session"
      const wrongName = await request(live(), "/api/v1/getting-started", {
        headers: { Cookie: cookieHeader({ [other]: session.session }) },
      })
      expect(wrongName.status).toBe(401)
      const rightName = await request(live(), "/api/v1/getting-started", { headers: authed(session) })
      expect(rightName.status).toBe(200)
    })

    test("a second login rotates the session and kills the prior ID", async () => {
      const first = await login(live())
      const second = await login(live(), first.session)
      expect(second.session).not.toBe(first.session)
      expect(second.csrf).not.toBe(first.csrf)

      const stale = await request(live(), "/api/v1/getting-started", { headers: authed(first) })
      expect(stale.status).toBe(401)
      const fresh = await request(live(), "/api/v1/getting-started", { headers: authed(second) })
      expect(fresh.status).toBe(200)
    })

    test("logout destroys the session and clears every auth cookie on its own path", async () => {
      const session = await login(live())
      const response = await request(live(), "/api/v1/browser-sessions/current", {
        method: "DELETE",
        headers: authed(session, { Origin: live().publicOrigin }),
      })
      record(mode, "DELETE /api/v1/browser-sessions/current", response)
      expect(response.status).toBe(204)
      const cleared = setCookies(response)
      expectDeletion(cookieNamed(cleared, cookieNames(mode).session, "/"), mode)
      expectDeletion(cookieNamed(cleared, cookieNames(mode).csrf, "/"), mode)
      expect(cleared.map((cookie) => cookie.name).sort()).toEqual(
        [cookieNames(mode).csrf, cookieNames(mode).session].sort(),
      )

      const after = await request(live(), "/api/v1/getting-started", { headers: authed(session) })
      expect(after.status).toBe(401)
    })

    test("logout from a foreign origin is refused and keeps the session", async () => {
      const session = await login(live())
      const response = await request(live(), "/api/v1/browser-sessions/current", {
        method: "DELETE",
        headers: authed(session, { Origin: HOSTILE_ORIGIN }),
      })
      expect(response.status).toBe(403)
      expect(response.headers.getSetCookie()).toEqual([])
      expect((await request(live(), "/api/v1/getting-started", { headers: authed(session) })).status).toBe(200)
    })

    test("logout from an opaque null Origin is refused even with non-http additional origins configured", async () => {
      const session = await login(live())
      const response = await request(live(), "/api/v1/browser-sessions/current", {
        method: "DELETE",
        headers: authed(session, { Origin: "null" }),
      })
      expect(response.status).toBe(403)
      expect(response.headers.getSetCookie()).toEqual([])
      expect((await request(live(), "/api/v1/getting-started", { headers: authed(session) })).status).toBe(200)
    })

    test("an encoded-slash traversal into the exempt logout path is refused with 400 before routing", async () => {
      const session = await login(live())
      for (const path of [
        "/api/v1/agents/x%2F..%2F..%2Fbrowser-sessions%2Fcurrent",
        "/api/v1/agents/x%2f..%2f..%2fbrowser-sessions%2fcurrent",
        "/api/v1/agents/x%5C..%5C..%5Cbrowser-sessions%5Ccurrent",
      ]) {
        const response = await request(live(), path, {
          method: "DELETE",
          headers: authed(session, { Origin: live().publicOrigin, "Content-Type": "application/json" }),
          body: "{}",
        })
        expect(response.status).toBe(400)
        expect(response.headers.get("cache-control")).toBe("no-store")
      }
      expect((await request(live(), "/api/v1/getting-started", { headers: authed(session) })).status).toBe(200)
    })

    test("a percent-encoded /api prefix still gets the CSRF double-submit check", async () => {
      const session = await login(live())
      const response = await request(live(), "/%61pi/v1/getting-started/dismissal", {
        method: "POST",
        headers: authed(session, { Origin: live().publicOrigin, "Content-Type": "application/json" }),
        body: "{}",
      })
      expect(response.status).toBe(403)
      expect(await response.json()).toMatchObject({
        error: { code: "csrf_required", message: "CSRF token required", status: 403 },
      })
    })

    test("CSRF double-submit is enforced end to end on an API mutation", async () => {
      const session = await login(live())
      const path = "/api/v1/getting-started/dismissal"
      const sameOrigin = { Origin: live().publicOrigin }
      const missing = await request(live(), path, { method: "POST", headers: authed(session, sameOrigin) })
      expect(missing.status).toBe(403)
      expect(await missing.json()).toMatchObject({
        error: { code: "csrf_required", message: "CSRF token required", status: 403 },
      })
      expect(missing.headers.get("cache-control")).toBe("no-store")

      const wrong = await request(live(), path, {
        method: "POST",
        headers: authed(session, {
          ...sameOrigin,
          "x-csrf-token": createHash("sha256").update(session.csrf).digest("hex"),
        }),
      })
      expect(wrong.status).toBe(403)
      expect(await wrong.json()).toMatchObject({
        error: { code: "csrf_invalid", message: "CSRF validation failed", status: 403 },
      })

      const matching = await request(live(), path, {
        method: "POST",
        headers: authed(session, { ...sameOrigin, "x-csrf-token": session.csrf }),
      })
      record(mode, "POST /api/v1/getting-started/dismissal", matching)
      expect(matching.status).toBe(200)
      expect(matching.headers.get("cache-control")).toBe("no-store")
    })

    test("a cross-origin form-action POST is rejected with 403", async () => {
      const session = await login(live())
      const hostile = await request(live(), "/license?/activate", {
        method: "POST",
        headers: authed(session, { Origin: HOSTILE_ORIGIN, "Content-Type": "application/x-www-form-urlencoded" }),
        body: "key=forged",
      })
      record(mode, "POST /license cross-origin", hostile)
      expect(hostile.status).toBe(403)

      const sameOrigin = await request(live(), "/license?/__no_such_action", {
        method: "POST",
        headers: authed(session, { Origin: live().publicOrigin, "Content-Type": "application/x-www-form-urlencoded" }),
        body: "key=probe",
      })
      expect(sameOrigin.status).toBe(404)
    })

    test("a cross-origin mutation without a content type is refused before the route runs", async () => {
      const session = await login(live())
      const hostile = await request(live(), "/api/v1/getting-started/dismissal", {
        method: "POST",
        headers: authed(session, { Origin: HOSTILE_ORIGIN, "x-csrf-token": session.csrf }),
      })
      expect(hostile.status).toBe(403)
      expect(hostile.headers.get("cache-control")).toBe("no-store")
      expect(await hostile.json()).toMatchObject({ error: { code: "cross_site_request_forbidden", status: 403 } })
    })

    test("a cookie-bearing form action with neither Sec-Fetch-Site nor Origin is refused, a same-origin one is not", async () => {
      const session = await login(live())
      const bare = await request(live(), "/license?/activate", {
        method: "POST",
        headers: authed(session, { "Content-Type": "application/x-www-form-urlencoded" }),
        body: "key=forged",
      })
      expect(bare.status).toBe(403)
      expect(await bare.json()).toMatchObject({ error: { code: "cross_site_request_forbidden" } })
      const crossSite = await request(live(), "/license?/activate", {
        method: "POST",
        headers: authed(session, {
          "Content-Type": "application/x-www-form-urlencoded",
          "Sec-Fetch-Site": "cross-site",
        }),
        body: "key=forged",
      })
      expect(crossSite.status).toBe(403)
      const fetchMetadata = await request(live(), "/license?/__no_such_action", {
        method: "POST",
        headers: authed(session, {
          "Content-Type": "application/x-www-form-urlencoded",
          "Sec-Fetch-Site": "same-origin",
        }),
        body: "key=probe",
      })
      expect(fetchMetadata.status).toBe(404)
    })

    test("a bearer-only API write without Origin is not treated as cross-site", async () => {
      const response = await request(live(), "/api/v1/getting-started/dismissal", {
        method: "POST",
        headers: { Authorization: "Bearer not.a.token", "Content-Type": "application/json" },
        body: "{}",
      })
      expect(response.status).toBe(401)
    })

    test("a POST from an opaque null Origin is refused even with a valid session and CSRF token", async () => {
      const session = await login(live())
      const response = await request(live(), "/api/v1/getting-started/dismissal", {
        method: "POST",
        headers: authed(session, { Origin: "null", "x-csrf-token": session.csrf }),
      })
      expect(response.status).toBe(403)
    })

    test("a body with no content type and no Origin is refused even with a valid session", async () => {
      const session = await login(live())
      const response = await request(live(), "/api/v1/getting-started/dismissal", {
        method: "POST",
        headers: authed(session, { "x-csrf-token": session.csrf }),
        body: new TextEncoder().encode('{"probe":true}'),
      })
      expect(response.status).toBe(403)
    })

    test("change-password with a session cookie but no Origin or CSRF token is refused and the password is kept", async () => {
      const session = await login(live())
      const response = await request(live(), "/api/v1/me/password", {
        method: "PUT",
        headers: authed(session, { "Content-Type": "application/json" }),
        body: JSON.stringify({
          currentPassword: OWNER_PASSWORD,
          newPassword: `Nw-${randomBytes(18).toString("base64url")}`,
        }),
      })
      expect(response.status).toBe(403)
      expect((await login(live())).response.status).toBe(201)
    })

    test("authenticated pages, data loads and API reads are no-store", async () => {
      const session = await login(live())
      const root = await request(live(), "/", { headers: authed(session) })
      record(mode, "GET / authenticated", root)
      expect(root.status).toBe(302)
      expect(root.headers.get("cache-control")).toBe("no-store")
      for (const path of ["/getting-started", "/getting-started/__data.json", "/api/v1/getting-started"]) {
        const response = await request(live(), path, { headers: authed(session) })
        record(mode, `GET ${path} authenticated`, response)
        expect(response.status).toBe(200)
        expect(response.headers.get("cache-control")).toBe("no-store")
      }
    })

    test("pages carry a per-request CSP nonce that matches every inline script", async () => {
      const first = await request(live(), "/login")
      record(mode, "GET /login anonymous", first)
      const second = await request(live(), "/login")
      expect(first.status).toBe(200)
      const header = first.headers.get("content-security-policy") ?? ""
      expect(header).toContain("frame-ancestors 'none'")
      expect(header).toContain("default-src 'self'")
      expect(header).toContain("form-action 'self'")
      expect(header).toContain("base-uri 'self'")
      const nonce = cspNonce(header)
      expect(nonce.length).toBeGreaterThanOrEqual(16)
      expect(cspNonce(second.headers.get("content-security-policy") ?? "")).not.toBe(nonce)

      const nonces = inlineScriptNonces(await first.text())
      expect(nonces.length).toBeGreaterThanOrEqual(2)
      expect(nonces.every((value) => value === nonce)).toBe(true)
      expect(first.headers.get("x-frame-options")).toBe("DENY")
      expect(first.headers.get("x-content-type-options")).toBe("nosniff")
      expect(first.headers.has("strict-transport-security")).toBe(mode === "secure")
    })

    test("apps sign in through the challenge API without cookies and no browser authorize endpoint remains", async () => {
      await resetOwnerSignInBudget()
      const verifier = randomBytes(48).toString("base64url")
      const form = (fields: Record<string, string>, headers: Record<string, string> = {}) => ({
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded", ...headers },
        body: new URLSearchParams(fields).toString(),
      })
      const challenge = {
        client_id: "ellmgate-tui",
        response_type: "code",
        scope: "openid email",
        code_challenge: createHash("sha256").update(verifier).digest("base64url"),
        code_challenge_method: "S256",
        username: OWNER_EMAIL,
      }

      const nativeRefresh = await request(
        live(),
        "/api/oidc/token",
        form({ grant_type: "refresh_token", client_id: "ellmgate-tui", refresh_token: "not-a-token" }),
      )
      expect({ status: nativeRefresh.status, body: await nativeRefresh.text() }).toEqual({
        status: 400,
        body: JSON.stringify({ error: "invalid_grant" }),
      })

      const refused = await request(live(), "/api/oidc/authorize-challenge", form({ ...challenge, password: "wrong" }))
      expect({ status: refused.status, body: await refused.text() }).toEqual({
        status: 400,
        body: JSON.stringify({ error: "access_denied", error_description: "Invalid credentials" }),
      })

      const crossSite = await request(
        live(),
        "/api/oidc/authorize-challenge",
        form({ ...challenge, password: "wrong" }, { Origin: HOSTILE_ORIGIN, "Sec-Fetch-Site": "cross-site" }),
      )
      expect(crossSite.status).toBe(400)
      expect(crossSite.headers.get("access-control-allow-origin")).toBeNull()
      expect(crossSite.headers.get("access-control-allow-credentials")).toBeNull()

      const session = await login(live())
      await resetOwnerSignInBudget()
      const withConsoleCookie = await request(
        live(),
        "/api/oidc/authorize-challenge",
        form({ ...challenge, password: "wrong" }, authed(session)),
      )
      expect(withConsoleCookie.status).toBe(400)
      expect(withConsoleCookie.headers.get("set-cookie")).toBeNull()
      const refreshWithCookie = await request(
        live(),
        "/api/oidc/token",
        form({ grant_type: "refresh_token", client_id: "ellmgate-tui", refresh_token: "not-a-token" }, authed(session)),
      )
      expect(await refreshWithCookie.json()).toEqual({ error: "invalid_grant" })

      const issued = await request(
        live(),
        "/api/oidc/authorize-challenge",
        form({ ...challenge, password: OWNER_PASSWORD }, authed(session)),
      )
      record(mode, "POST /api/oidc/authorize-challenge", issued)
      expect(issued.status).toBe(200)
      expect(issued.headers.get("cache-control")).toBe("no-store")
      expect(issued.headers.get("set-cookie")).toBeNull()
      expect(issued.headers.get("access-control-allow-credentials")).toBeNull()
      const { authorization_code: code } = (await issued.json()) as { authorization_code: string }

      const tokens = await request(
        live(),
        "/api/oidc/token",
        form({ grant_type: "authorization_code", client_id: "ellmgate-tui", code, code_verifier: verifier }),
      )
      expect(tokens.status).toBe(200)
      expect(((await tokens.json()) as { token_type: string }).token_type).toBe("Bearer")
      const replay = await request(
        live(),
        "/api/oidc/token",
        form({ grant_type: "authorization_code", client_id: "ellmgate-tui", code, code_verifier: verifier }),
      )
      expect(replay.status).toBe(400)

      for (const retired of ["/api/oidc/authorize", "/api/oidc/device-authorization", "/sign-in", "/device"]) {
        const response = await request(live(), retired)
        expect(response.status, retired).toBe(404)
      }
    })
  })
}

const LOG_LINE_SCHEMA = z.looseObject({ event: z.unknown().optional(), entries: z.unknown().optional() })
type LogLine = z.infer<typeof LOG_LINE_SCHEMA>

function safeJson(line: string): unknown {
  try {
    return JSON.parse(line)
  } catch {
    return null
  }
}

function logLines(path: string): readonly LogLine[] {
  if (!existsSync(path)) return []
  return readFileSync(path, "utf8")
    .split(/\r?\n/)
    .filter((line) => line.startsWith("{"))
    .flatMap((line): LogLine[] => {
      const parsed = LOG_LINE_SCHEMA.safeParse(safeJson(line))
      return parsed.success ? [parsed.data] : []
    })
}

async function waitForLogEvent(path: string, event: string, timeoutMs: number): Promise<LogLine | undefined> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const found = logLines(path).find((line) => line.event === event)
    if (found) return found
    await Bun.sleep(250)
  }
  return undefined
}

describe.skipIf(!available)("built server ships the compromised password list", () => {
  let server: BuiltServer | undefined
  let logDir: ScratchDir | undefined

  beforeAll(async () => {
    if (!appRole) throw new Error("application role missing")
    logDir = await createScratchDir("ellmgate-built-server-logs")
    server = await startBuiltServer({
      mode: "insecure",
      databaseUrl: appRole.url,
      redisUrl: REDIS_URL,
      encryptionKey,
      secrets: secrets(),
      extraEnv: {
        ADMIN_CONSOLE_LOG_DIR: logDir.path,
        ADMIN_CONSOLE_LOG_LEVEL: "info",
        ADMIN_SETUP_TOKEN: SETUP_CODE,
        COMPROMISED_PASSWORD_LIST_PATH: "",
        PASSWORD_BREACH_LOOKUP: "off",
      },
    })
  }, BOOT_TIMEOUT_MS + 60_000)

  afterAll(async () => {
    await server?.stop()
    if (logDir) await removeScratchDir(logDir)
  }, 30_000)

  test("loads the bundled list at boot, before any password is checked, with more than 10,000 entries", async () => {
    if (!logDir) throw new Error("log directory missing")
    const logPath = join(logDir.path, "admin-console.log")
    const loaded = await waitForLogEvent(logPath, "password_screen.list_loaded", 30_000)
    expect(typeof loaded?.entries).toBe("number")
    expect(Number(loaded?.entries)).toBeGreaterThan(10_000)
    expect(logLines(logPath).some((line) => line.event === "password_screen.list_missing")).toBe(false)
  }, 45_000)
})
