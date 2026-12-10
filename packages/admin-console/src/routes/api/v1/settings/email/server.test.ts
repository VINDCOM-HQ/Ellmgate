import { beforeEach, describe, expect, mock, test } from "bun:test"
import { ApiError } from "#lib/server/api-utils.ts"
import { requiresCsrfCheck } from "#lib/server/request-path.ts"
import { MailSettings } from "@vindcom/platform-core/schemas/mail-settings"

const TENANT = "a0000000-0000-4000-8000-000000000001"
const FOREIGN_TENANT = "b0000000-0000-4000-8000-000000000002"
const CSRF = "csrf-token-value"
const ADMIN_UUID = "c0000000-0000-4000-8000-000000000003"
const PASSWORD = "Relay-secret-value-3e91"
const ADMIN_EMAIL = "admin@corp.example"

type AuthMode = "admin" | "viewer" | "unauthenticated" | "forbidden"

const state = {
  auth: "admin" as AuthMode,
  email: ADMIN_EMAIL,
  saveError: null as ApiError | null,
  sendOutcome: { status: "sent", recipients: 1 } as MailSettings.SendOutcome,
  testAllowed: true,
}
const roleRequests: unknown[] = []
const saved: Array<{ tenantId: string; update: Record<string, unknown>; updatedBy: string | null }> = []
const sends: Array<{ tenantId: string; purpose: string; message: { to: string[]; subject: string; text: string } }> = []
const audits: Array<Record<string, unknown>> = []

const STORED: MailSettings.Settings = {
  enabled: true,
  host: "smtp.corp.example",
  port: 587,
  security: "starttls",
  username: "ellmgate-console",
  passwordConfigured: true,
  fromAddress: "console@corp.example",
  replyTo: null,
  configured: true,
  updatedAt: "2026-11-28T00:00:00.000Z",
}

mock.module("#lib/server/auth.ts", () => ({
  requireRole: async (_request: Request, roles: unknown) => {
    roleRequests.push(roles)
    if (state.auth === "unauthenticated") throw new ApiError(401, "Authentication failed")
    if (state.auth === "forbidden") throw new ApiError(403, "Insufficient permissions")
    if (state.auth === "viewer" && roles === "manage_platform") throw new ApiError(403, "Insufficient permissions")
    return {
      tenantId: TENANT,
      userId: "admin-sub",
      email: state.email,
      roles: [],
      session: { id: "s", csrfToken: CSRF },
    }
  },
  validateCsrf: (request: Request, session: { csrfToken: string }) => {
    if (request.headers.get("x-csrf-token") !== session.csrfToken) throw new ApiError(403, "CSRF validation failed")
  },
}))

mock.module("#lib/server/audit.ts", () => ({
  auditLog: async (_auth: unknown, _request: Request, status: number, options: Record<string, unknown>) => {
    audits.push({ status, ...options })
  },
}))

mock.module("#lib/server/enrollment/admin-actor.ts", () => ({
  resolveAdminActor: async () => ({
    userUuid: ADMIN_UUID,
    auditId: ADMIN_UUID,
    email: ADMIN_EMAIL,
    authSource: "local",
    isOwner: true,
  }),
}))

mock.module("#lib/server/email/mail-settings-store.ts", () => ({
  loadMailSettings: async () => STORED,
  saveMailSettings: async (tenantId: string, update: Record<string, unknown>, updatedBy: string | null) => {
    if (state.saveError) throw state.saveError
    saved.push({ tenantId, update, updatedBy })
    const password = update.password === undefined ? "kept" : update.password === null ? "cleared" : "replaced"
    return {
      before: { ...MailSettings.UNCONFIGURED },
      after: {
        ...STORED,
        enabled: update.enabled,
        host: update.host,
        port: update.port,
        security: update.security,
        username: update.username,
        fromAddress: update.fromAddress,
        replyTo: update.replyTo ?? null,
        passwordConfigured: password !== "cleared",
      },
      password,
    }
  },
}))

mock.module("#lib/server/email/mail-sender.ts", () => ({
  sendMail: async (tenantId: string, purpose: string, message: { to: string[]; subject: string; text: string }) => {
    sends.push({ tenantId, purpose, message })
    return state.sendOutcome
  },
}))

mock.module("#lib/server/email/mail-limits.ts", () => ({
  mailLimits: async () => ({
    consumeTest: async () => (state.testAllowed ? { allowed: true } : { allowed: false, retryAfterSeconds: 600 }),
  }),
}))

const settings = await import("./+server")
const tests = await import("./test-messages/+server")

const BASE = "https://console.example.com/api/v1/settings/email"

const VALID = {
  enabled: true,
  host: "SMTP.Corp.Example",
  port: 587,
  security: "starttls",
  username: "ellmgate-console",
  password: PASSWORD,
  fromAddress: "console@corp.example",
  replyTo: "security@corp.example",
}

function jsonRequest(url: string, method: string, body: unknown, csrf: string | null = CSRF): Request {
  const headers = new Headers({ "content-type": "application/json" })
  if (csrf) headers.set("x-csrf-token", csrf)
  return new Request(url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) })
}

function read(): Promise<Response> {
  return settings.GET({ request: new Request(BASE) } as never) as Promise<Response>
}

function patch(body: unknown, csrf: string | null = CSRF): Promise<Response> {
  return settings.PATCH({ request: jsonRequest(BASE, "PATCH", body, csrf) } as never) as Promise<Response>
}

function sendTest(body?: unknown, csrf: string | null = CSRF): Promise<Response> {
  return tests.POST({ request: jsonRequest(`${BASE}/test-messages`, "POST", body, csrf) } as never) as Promise<Response>
}

describe("/api/v1/settings/email", () => {
  beforeEach(() => {
    state.auth = "admin"
    state.email = ADMIN_EMAIL
    state.saveError = null
    state.sendOutcome = { status: "sent", recipients: 1 }
    state.testAllowed = true
    roleRequests.length = 0
    saved.length = 0
    sends.length = 0
    audits.length = 0
  })

  test("answers 401 to an unauthenticated caller on every route and changes nothing", async () => {
    state.auth = "unauthenticated"
    for (const response of [await read(), await patch(VALID), await sendTest()]) expect(response.status).toBe(401)
    expect(saved).toEqual([])
    expect(sends).toEqual([])
  })

  test("answers 403 to a caller without manage_platform on every route", async () => {
    state.auth = "forbidden"
    for (const response of [await read(), await patch(VALID), await sendTest()]) expect(response.status).toBe(403)
    expect(saved).toEqual([])
    expect(sends).toEqual([])
  })

  test("lets a configuration viewer read the settings but not change them or send a test", async () => {
    state.auth = "viewer"
    const response = await read()
    expect(response.status).toBe(200)
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect(roleRequests[0]).toEqual(["manage_platform", "view_configuration"])
    expect((await patch(VALID)).status).toBe(403)
    expect((await sendTest()).status).toBe(403)
    expect(saved).toEqual([])
    expect(sends).toEqual([])
  })

  test("never returns the password, only whether one is stored", async () => {
    const body = await (await read()).json()
    expect(body.data).toEqual(STORED)
    expect(JSON.stringify(body)).not.toContain(PASSWORD)
    expect(body.data.password).toBeUndefined()
  })

  test("refuses a change or a test send without the CSRF token", async () => {
    expect((await patch(VALID, null)).status).toBe(403)
    expect((await patch(VALID, "wrong")).status).toBe(403)
    expect((await sendTest(undefined, null)).status).toBe(403)
    expect(saved).toEqual([])
    expect(sends).toEqual([])
    expect(requiresCsrfCheck("/api/v1/settings/email", "PATCH")).toBe(true)
    expect(requiresCsrfCheck("/api/v1/settings/email/test-messages", "POST")).toBe(true)
    expect(requiresCsrfCheck("/api/v1/settings/email", "GET")).toBe(false)
  })

  test("saves for the caller's own tenant and refuses a tenant id in the body", async () => {
    expect((await patch({ ...VALID, tenantId: FOREIGN_TENANT })).status).toBe(400)
    expect(saved).toEqual([])
    const response = await patch(VALID)
    expect(response.status).toBe(200)
    expect(saved).toEqual([
      { tenantId: TENANT, updatedBy: ADMIN_UUID, update: { ...VALID, host: "smtp.corp.example" } },
    ])
  })

  test("audits the change by field name and password action, never the password or any address", async () => {
    await patch(VALID)
    expect(audits).toEqual([
      expect.objectContaining({
        status: 200,
        action: "email_settings.updated",
        resource: "email_settings",
        resourceId: TENANT,
        details: expect.objectContaining({ password: "replaced" }),
      }),
    ])
    const details = audits[0]?.details as Record<string, unknown> & {
      change: { v: number; fields: string[]; masked: string[] }
    }
    expect(details.change.v).toBe(1)
    expect(details.change.fields).toEqual(
      expect.arrayContaining([
        "enabled",
        "host",
        "username",
        "passwordConfigured",
        "fromAddress",
        "replyTo",
        "password",
      ]),
    )
    expect(details.change.masked).toEqual(
      expect.arrayContaining(["username", "passwordConfigured", "fromAddress", "password"]),
    )
    expect(details).not.toHaveProperty("before")
    expect(details).not.toHaveProperty("after")
    expect(details).not.toHaveProperty("changed")
    const text = JSON.stringify(audits)
    for (const secret of [PASSWORD, "console@corp.example", "security@corp.example", "ellmgate-console"]) {
      expect(text).not.toContain(secret)
    }
  })

  test("refuses invalid settings: plain text, bad ports, CRLF in any header field and unknown fields", async () => {
    for (const body of [
      { ...VALID, security: "none" },
      { ...VALID, port: 0 },
      { ...VALID, port: 70000 },
      { ...VALID, host: "smtp.corp.example:25" },
      { ...VALID, fromAddress: "console@corp.example\r\nBcc: victim@example.com" },
      { ...VALID, replyTo: "a@corp.example\nBcc: victim@example.com" },
      { ...VALID, username: "user\r\nRSET" },
      { ...VALID, password: "pw\u0000x" },
      { ...VALID, fromAddress: "Console <console@corp.example>" },
      { ...VALID, allowPlainText: true },
      {},
    ]) {
      expect((await patch(body)).status).toBe(400)
    }
    expect(saved).toEqual([])
    expect(audits).toEqual([])
  })

  test("passes the store's refusal through when a stored password would follow a new server", async () => {
    state.saveError = new ApiError(400, MailSettings.PROBLEM_MESSAGES.mail_password_reenter, "mail_password_reenter")
    const response = await patch({ ...VALID, password: undefined, host: "smtp.other.example" })
    expect(response.status).toBe(400)
    expect((await response.json()).error.code).toBe("mail_password_reenter")
    expect(audits).toEqual([])
  })
})

describe("/api/v1/settings/email/test-messages", () => {
  beforeEach(() => {
    state.auth = "admin"
    state.email = ADMIN_EMAIL
    state.sendOutcome = { status: "sent", recipients: 1 }
    state.testAllowed = true
    sends.length = 0
    audits.length = 0
  })

  test("sends one plain-text test email to the signed-in administrator only, and audits the count and outcome", async () => {
    const response = await sendTest()
    expect(response.status).toBe(200)
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect((await response.json()).data).toEqual({ outcome: "sent", recipients: 1 })
    expect(sends).toHaveLength(1)
    expect(sends[0]).toMatchObject({ tenantId: TENANT, purpose: "test", message: { to: [ADMIN_EMAIL] } })
    expect(audits).toEqual([
      expect.objectContaining({
        action: "email_settings.test_sent",
        resource: "email_settings",
        resourceId: TENANT,
        details: { recipientCount: 1, outcome: "sent", change: { v: 1, fields: [], masked: [] } },
      }),
    ])
    expect(JSON.stringify(audits)).not.toContain(ADMIN_EMAIL)
  })

  test("refuses a free-text recipient or any other field", async () => {
    for (const body of [{ to: "victim@example.com" }, { to: ["victim@example.com"] }, { subject: "x" }]) {
      expect((await sendTest(body)).status).toBe(400)
    }
    expect(sends).toEqual([])
  })

  test("refuses when the signed-in account has no usable email address", async () => {
    state.email = "not-an-address\r\nBcc: victim@example.com"
    const response = await sendTest()
    expect(response.status).toBe(400)
    expect((await response.json()).error.code).toBe("mail_test_recipient_invalid")
    expect(sends).toEqual([])
  })

  test("rate limits test sends per administrator and audits the refusal", async () => {
    state.testAllowed = false
    const response = await sendTest()
    expect(response.status).toBe(429)
    expect(response.headers.get("retry-after")).toBe("600")
    expect(sends).toEqual([])
    expect(audits[0]).toMatchObject({
      action: "email_settings.test_sent",
      details: { recipientCount: 1, outcome: "rate_limited" },
    })
  })

  test("answers each outcome with its own status and code, and audits it", async () => {
    const cases: Array<[MailSettings.SendOutcome, number, string]> = [
      [{ status: "not_configured" }, 409, "mail_not_configured"],
      [{ status: "rate_limited", retryAfterSeconds: 60 }, 429, "mail_rate_limited"],
      [{ status: "invalid" }, 400, "mail_invalid"],
      [{ status: "failed", failure: "tls_failed", transient: false }, 502, "mail_tls_failed"],
      [{ status: "failed", failure: "auth_failed", transient: false }, 502, "mail_auth_failed"],
      [{ status: "failed", failure: "timeout", transient: true }, 502, "mail_timeout"],
    ]
    for (const [outcome, status, code] of cases) {
      state.sendOutcome = outcome
      audits.length = 0
      const response = await sendTest()
      expect(response.status).toBe(status)
      const body = await response.json()
      expect(body.error.code).toBe(code)
      expect(audits[0]?.details).toEqual({
        recipientCount: 1,
        outcome: outcome.status === "failed" ? outcome.failure : outcome.status,
        change: { v: 1, fields: [], masked: [] },
      })
    }
  })
})
