import { describe, it, expect, mock, beforeEach, afterAll } from "bun:test"
import { ConsoleCookieNames } from "#lib/console-cookie-names.ts"
import { isSecureCookies } from "#runtime-env"

type Session = { id: string; tenantId: string; userId: string; email: string; groups: string[]; idpType: string }

const SESSION_COOKIE = ConsoleCookieNames.session(isSecureCookies())

let session: Session | null
let allowed: boolean
let destroyed: string[]
let audits: Array<{ event: string; details: Record<string, unknown> }>
let accessChecks: number

mock.module("./session-store", () => ({
  SessionStore: {
    get: async () => session,
    destroy: async (id: string) => {
      destroyed.push(id)
    },
  },
}))
mock.module("./session-auth-mode", () => ({ sessionForAuthMode: async (value: Session | null) => value }))
mock.module("./console-access", () => ({
  ConsoleAccess: {
    REFUSAL_PAGE: "/login/app-account",
    allowedFor: async () => {
      accessChecks += 1
      return allowed
    },
  },
}))
mock.module("./auth", () => ({
  auditAuthEvent: async (event: string, details: Record<string, unknown>) => {
    audits.push({ event, details })
  },
}))
mock.module("#db", () => ({
  db: () => ({ select: () => ({ from: () => ({ where: () => ({ limit: async () => [{ id: "user-uuid" }] }) }) }) }),
}))

const { ConsoleSessionGate } = await import("./console-session-gate")

afterAll(() => {
  mock.restore()
})

type Jar = { get: (name: string) => string | undefined; delete: (name: string) => void; deleted: string[] }

function jar(values: Record<string, string>): Jar {
  const deleted: string[] = []
  return { get: (name) => values[name], delete: (name) => void deleted.push(name), deleted }
}

function check(input: {
  pathname: string
  cookies?: Jar
  guardedPath?: boolean
  isDataRequest?: boolean
  headers?: Record<string, string>
}) {
  return ConsoleSessionGate.check({
    request: new Request(`https://console.test${input.pathname}`, { headers: input.headers ?? {} }),
    cookies: (input.cookies ?? jar({ [SESSION_COOKIE]: "s".repeat(64) })) as never,
    pathname: input.pathname,
    guardedPath: input.guardedPath ?? input.pathname.startsWith("/api/"),
    isDataRequest: input.isDataRequest ?? false,
  })
}

describe("ConsoleSessionGate", () => {
  beforeEach(() => {
    session = {
      id: "s".repeat(64),
      tenantId: "tenant",
      userId: "local:member@corp.example",
      email: "member@corp.example",
      groups: [],
      idpType: "local",
    }
    allowed = false
    destroyed = []
    audits = []
    accessChecks = 0
  })

  for (const page of ["/", "/users", "/models", "/settings", "/wiki", "/sessions", "/usage"]) {
    it(`refuses the console page ${page} to a session without console_access and ends it`, async () => {
      const cookies = jar({ [SESSION_COOKIE]: "s".repeat(64) })
      expect(await check({ pathname: page, cookies })).toBe("refuse_page")
      expect(destroyed).toEqual(["s".repeat(64)])
      expect(cookies.deleted).toContain(SESSION_COOKIE)
    })
  }

  for (const api of ["/api/v1/users", "/api/v1/models", "/api/v1/roles", "/api/v1/policies"]) {
    it(`refuses the cookie-authenticated admin API ${api} with 403`, async () => {
      expect(await check({ pathname: api })).toBe("refuse_api")
    })
  }

  it("treats a SvelteKit data request as signed out rather than redirecting it", async () => {
    expect(await check({ pathname: "/users/__data.json", isDataRequest: true })).toBe("signed_out")
    expect(destroyed).toHaveLength(1)
  })

  it("audits the refusal with the user id only", async () => {
    await check({ pathname: "/users" })
    expect(audits).toEqual([
      {
        event: "auth_failure",
        details: {
          tenantId: "tenant",
          userId: "user-uuid",
          subjectSpace: "console",
          reason: "console_access_revoked",
          path: "/users",
        },
      },
    ])
    expect(JSON.stringify(audits)).not.toContain("member@corp.example")
  })

  it("lets a session with console_access through untouched", async () => {
    allowed = true
    expect(await check({ pathname: "/users" })).toBe("pass")
    expect(destroyed).toEqual([])
  })

  it("leaves bearer-authenticated client calls alone, even with a stray cookie", async () => {
    expect(await check({ pathname: "/api/v1/device/bootstrap", headers: { Authorization: "Bearer a.b.c" } })).toBe(
      "pass",
    )
    expect(await check({ pathname: "/api/v1/me/password", headers: { Authorization: "Bearer a.b.c" } })).toBe("pass")
    expect(accessChecks).toBe(0)
  })

  it("does not apply to the issuer endpoints, internal routes or the refusal page", async () => {
    for (const pathname of [
      "/api/oidc/authorize-challenge",
      "/api/oidc/token",
      "/internal/v1/gateway/trusted-issuers",
      "/health",
      "/login/app-account",
    ]) {
      expect(await check({ pathname }), pathname).toBe("pass")
    }
    expect(accessChecks).toBe(0)
  })

  it("passes a request without a console session", async () => {
    expect(await check({ pathname: "/users", cookies: jar({}) })).toBe("pass")
    session = null
    expect(await check({ pathname: "/users" })).toBe("pass")
  })
})
