import { afterEach, describe, expect, it } from "bun:test"
import { z } from "zod"
import { ConsoleClient, CookieJar } from "./console"

const servers: { stop: (force?: boolean) => void }[] = []

afterEach(() => {
  for (const server of servers.splice(0)) server.stop(true)
})

type Seen = {
  method: string
  path: string
  cookie: string | null
  csrf: string | null
  origin: string | null
  contentType: string | null
  body: string
}

function fakeConsole(routes: Record<string, (request: Request, seen: Seen) => Response | Promise<Response>>) {
  const seen: Seen[] = []
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: async (request) => {
      const url = new URL(request.url)
      const entry: Seen = {
        method: request.method,
        path: url.pathname,
        cookie: request.headers.get("cookie"),
        csrf: request.headers.get("x-csrf-token"),
        origin: request.headers.get("origin"),
        contentType: request.headers.get("content-type"),
        body: await request.text(),
      }
      seen.push(entry)
      const handler = routes[`${request.method} ${url.pathname}`]
      return handler ? handler(request, entry) : new Response("not found", { status: 404 })
    },
  })
  servers.push(server)
  return { url: `http://127.0.0.1:${server.port}`, seen }
}

const sessionCookies = (): Headers => {
  const headers = new Headers({ "content-type": "application/json" })
  headers.append("set-cookie", "__session=s3ss10n; Path=/; HttpOnly; SameSite=Lax")
  headers.append("set-cookie", "__csrf=csrf-value; Path=/; SameSite=Lax")
  return headers
}

describe("CookieJar", () => {
  it("keeps the latest value per name and drops deleted cookies", () => {
    const jar = new CookieJar()
    const headers = new Headers()
    headers.append("set-cookie", "__session=a; Path=/")
    headers.append("set-cookie", "__csrf=b; Path=/")
    jar.absorb(headers)
    const next = new Headers()
    next.append("set-cookie", "__session=c; Path=/")
    next.append("set-cookie", "__csrf=; Path=/; Max-Age=0")
    jar.absorb(next)
    expect(jar.header()).toBe("__session=c")
    expect(jar.get("__csrf")).toBeNull()
  })
})

describe("ConsoleClient sign-in", () => {
  it("creates the first owner through setup on a fresh console", async () => {
    const fake = fakeConsole({
      "GET /api/v1/setup": () => Response.json({ data: { available: true, completed: false } }),
      "POST /api/v1/setup": () =>
        new Response(JSON.stringify({ data: { recovery: null, recoveryPending: false } }), {
          headers: sessionCookies(),
        }),
    })
    const client = ConsoleClient.create(fake.url, "preset-setup-code")
    await client.signInAdmin({ email: "owner@conformance.test", password: "p".repeat(24) })
    expect(fake.seen.map((entry) => `${entry.method} ${entry.path}`)).toEqual([
      "GET /api/v1/setup",
      "POST /api/v1/setup",
    ])
    expect(JSON.parse(fake.seen[1]?.body ?? "{}")).toEqual({
      email: "owner@conformance.test",
      password: "p".repeat(24),
      setupCode: "preset-setup-code",
    })
    expect(fake.seen[1]?.origin).toBe(fake.url)
  })

  it("refuses to create the first owner without the setup code", async () => {
    const fake = fakeConsole({
      "GET /api/v1/setup": () => Response.json({ data: { available: true, completed: false } }),
    })
    await expect(
      ConsoleClient.create(fake.url, undefined).signInAdmin({
        email: "owner@conformance.test",
        password: "p".repeat(24),
      }),
    ).rejects.toThrow("ADMIN_SETUP_TOKEN is not set")
    expect(fake.seen.map((entry) => entry.method)).toEqual(["GET"])
  })

  it("signs in locally when the owner already exists", async () => {
    const fake = fakeConsole({
      "GET /api/v1/setup": () => Response.json({ data: { available: true, completed: true } }),
      "POST /api/v1/browser-sessions": () =>
        new Response(JSON.stringify({ data: { passwordChangeRequired: false } }), {
          status: 201,
          headers: sessionCookies(),
        }),
    })
    await ConsoleClient.create(fake.url).signInAdmin({ email: "owner@conformance.test", password: "x".repeat(24) })
    expect(fake.seen.at(-1)?.path).toBe("/api/v1/browser-sessions")
    expect(JSON.parse(fake.seen.at(-1)?.body ?? "{}")).toEqual({
      grant: "password",
      email: "owner@conformance.test",
      password: "x".repeat(24),
    })
  })

  it("never puts the password in an error", async () => {
    const fake = fakeConsole({
      "GET /api/v1/setup": () => Response.json({ data: { available: true, completed: true } }),
      "POST /api/v1/browser-sessions": () => Response.json({ error: "Invalid credentials" }, { status: 401 }),
    })
    const secret = "never-print-this-password"
    const failure = await ConsoleClient.create(fake.url)
      .signInAdmin({ email: "owner@conformance.test", password: secret })
      .catch((error: unknown) => error)
    expect(String(failure)).toContain("401")
    expect(String(failure)).not.toContain(secret)
  })
})

describe("ConsoleClient admin calls", () => {
  it("sends the session cookie and the double-submit CSRF header and unwraps data", async () => {
    const fake = fakeConsole({
      "GET /api/v1/setup": () => Response.json({ data: { available: true, completed: true } }),
      "POST /api/v1/browser-sessions": () => new Response("{}", { status: 201, headers: sessionCookies() }),
      "POST /api/v1/user-keys/abc/revocation": () =>
        Response.json({ data: { id: "abc", revoked: true, blocked: true, activationId: "act" } }),
    })
    const client = ConsoleClient.create(fake.url)
    await client.signInAdmin({ email: "o@conformance.test", password: "y".repeat(24) })
    const result = await client.admin(
      "POST",
      "/api/v1/user-keys/abc/revocation",
      { block: true },
      z.object({ revoked: z.boolean() }).passthrough(),
    )
    expect(result.revoked).toBe(true)
    const call = fake.seen.at(-1)
    expect(call?.cookie).toContain("__session=s3ss10n")
    expect(call?.csrf).toBe("csrf-value")
    expect(call?.origin).toBe(fake.url)
    expect(JSON.parse(call?.body ?? "{}")).toEqual({ block: true })
  })

  it("reports the status and code of a refused admin call", async () => {
    const fake = fakeConsole({
      "GET /api/v1/enrollment-activations": () =>
        Response.json({ error: "Forbidden", code: "forbidden" }, { status: 403 }),
    })
    await expect(
      ConsoleClient.create(fake.url).admin("GET", "/api/v1/enrollment-activations", undefined, z.unknown()),
    ).rejects.toThrow(/GET \/api\/v1\/enrollment-activations answered 403 forbidden/)
  })
})

describe("ConsoleClient.agentToken", () => {
  const challenged = () => Response.json({ authorization_code: "code-1" })

  it("signs the user in through the authorization challenge endpoint and PKCE, with no browser session or password grant", async () => {
    const fake = fakeConsole({
      "POST /api/oidc/authorize-challenge": challenged,
      "POST /api/oidc/token": () =>
        Response.json({ access_token: "eyJ.access", id_token: "eyJ.id", token_type: "Bearer", expires_in: 900 }),
    })
    const token = await ConsoleClient.create(fake.url).agentToken({
      email: "u@conformance.test",
      password: "z".repeat(24),
    })
    expect(token).toBe("eyJ.access")
    const challenge = fake.seen.find((entry) => entry.path === "/api/oidc/authorize-challenge")
    const challengeForm = new URLSearchParams(challenge?.body ?? "")
    expect(challenge?.cookie).toBeNull()
    expect(challengeForm.get("client_id")).toBe("ellmgate-tui")
    expect(challengeForm.get("code_challenge_method")).toBe("S256")
    expect(fake.seen.some((entry) => entry.path === "/api/v1/browser-sessions")).toBe(false)
    const exchange = fake.seen.find((entry) => entry.path === "/api/oidc/token")
    const form = new URLSearchParams(exchange?.body ?? "")
    expect(exchange?.contentType).toContain("application/x-www-form-urlencoded")
    expect(form.get("grant_type")).toBe("authorization_code")
    expect(form.get("client_id")).toBe("ellmgate-tui")
    expect(form.get("code")).toBe("code-1")
    expect(form.get("code_verifier")?.length).toBeGreaterThanOrEqual(43)
    expect(form.has("redirect_uri")).toBe(false)
    expect(form.has("password")).toBe(false)
  })

  it("fails without echoing the token endpoint body", async () => {
    const fake = fakeConsole({
      "POST /api/oidc/authorize-challenge": challenged,
      "POST /api/oidc/token": () =>
        Response.json({ error: "invalid_grant", error_description: "secret" }, { status: 400 }),
    })
    const failure = await ConsoleClient.create(fake.url)
      .agentToken({ email: "u", password: "z".repeat(24) })
      .catch((error: unknown) => String(error))
    expect(failure).toContain("token exchange answered 400")
    expect(failure).not.toContain("secret")
  })

  it("fails on a refused challenge without echoing it", async () => {
    const fake = fakeConsole({
      "POST /api/oidc/authorize-challenge": () =>
        Response.json({ error: "access_denied", error_description: "Invalid credentials" }, { status: 400 }),
    })
    const failure = await ConsoleClient.create(fake.url)
      .agentToken({ email: "u", password: "wrong" })
      .catch((error: unknown) => String(error))
    expect(failure).toContain("authorization challenge answered 400")
    expect(failure).not.toContain("Invalid credentials")
  })
})

describe("ConsoleClient.registerUserKey", () => {
  it("returns the status, the parsed body and the certificate header", async () => {
    const fake = fakeConsole({
      "POST /api/v1/device/user-keys": () => Response.json({ code: "user_key_blocked" }, { status: 403 }),
    })
    const answer = await ConsoleClient.create(fake.url).registerUserKey("bearer-x", { v: 1 })
    expect(answer).toEqual({ status: 403, body: { code: "user_key_blocked" } })
    expect(fake.seen[0]?.cookie).toBeNull()
  })
})

describe("ConsoleClient.changePassword", () => {
  const signIn = () =>
    new Response(JSON.stringify({ data: { passwordChangeRequired: false } }), {
      status: 201,
      headers: sessionCookies(),
    })

  it("changes a temporary password in the user's own console session with the CSRF token", async () => {
    const fake = fakeConsole({
      "POST /api/v1/browser-sessions": signIn,
      "PUT /api/v1/me/password": () => Response.json({ data: { reauthenticationRequired: true } }),
    })
    await ConsoleClient.create(fake.url).changePassword({ email: "u", password: "t".repeat(24) }, "n".repeat(24))
    const change = fake.seen.find((entry) => entry.path === "/api/v1/me/password")
    expect(change?.cookie).toContain("__session=s3ss10n")
    expect(change?.csrf).toBe("csrf-value")
    expect(change?.origin).toBe(fake.url)
    expect(JSON.parse(change?.body ?? "{}")).toEqual({ currentPassword: "t".repeat(24), newPassword: "n".repeat(24) })
  })

  it("reports a refusal without the new password", async () => {
    const fake = fakeConsole({
      "POST /api/v1/browser-sessions": signIn,
      "PUT /api/v1/me/password": () => Response.json({ error: "Bad" }, { status: 400 }),
    })
    const failure = await ConsoleClient.create(fake.url)
      .changePassword({ email: "u", password: "t".repeat(24) }, "secret-new-password-value")
      .catch((error: unknown) => String(error))
    expect(failure).toContain("400")
    expect(failure).not.toContain("secret-new-password-value")
  })
})
