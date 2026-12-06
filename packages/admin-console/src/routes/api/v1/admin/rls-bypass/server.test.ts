import { beforeEach, describe, expect, it, mock } from "bun:test"
import * as actualAuth from "#lib/server/auth.ts"
import * as actualAudit from "#lib/server/audit.ts"
import * as actualLocalAdmin from "#lib/server/local-admin.ts"
import * as actualSessionStore from "#lib/server/session-store.ts"
import { ApiError } from "#lib/server/api-utils.ts"
import { requiresCsrfCheck } from "#lib/server/request-path.ts"
import { FOREIGN_TENANT_ID, HOME_TENANT_ID, createFakeDb } from "#lib/server/route-access.test-fixture.ts"

const CSRF = "csrf-token-for-rls-bypass"
const OWNER_SUBJECT = "owner-subject"
const OWNER_ID = "c1000000-0000-4000-8000-000000000001"

type Caller = "none" | "owner-session" | "member-session" | "owner-bearer" | "foreign-owner-session"

const state = {
  caller: "owner-session" as Caller,
  bypassWrites: [] as Array<number | null>,
  passwordOk: true,
}

const fake = createFakeDb({
  user: [
    {
      id: OWNER_ID,
      tenantId: HOME_TENANT_ID,
      idpUserId: OWNER_SUBJECT,
      email: "owner@corp.example",
      authSource: "local",
      enabled: true,
      isOwner: true,
    },
    {
      id: crypto.randomUUID(),
      tenantId: HOME_TENANT_ID,
      idpUserId: "member-subject",
      email: "m@corp.example",
      authSource: "local",
      enabled: true,
      isOwner: false,
    },
    {
      id: crypto.randomUUID(),
      tenantId: FOREIGN_TENANT_ID,
      idpUserId: "foreign-owner",
      email: "f@other.example",
      authSource: "local",
      enabled: true,
      isOwner: true,
    },
  ],
})

function session(userId: string, tenantId: string) {
  return { id: "session-1", userId, tenantId, csrfToken: CSRF, rlsBypassUntil: undefined }
}

mock.module("#db", () => ({ db: fake.db }))
mock.module("#lib/server/auth.ts", () => ({
  ...actualAuth,
  requireAuth: async () => {
    switch (state.caller) {
      case "none":
        throw new ApiError(401, "Missing or invalid authentication")
      case "owner-bearer":
        return {
          tenantId: HOME_TENANT_ID,
          userId: OWNER_SUBJECT,
          subjectSpace: "idp",
          email: "owner@corp.example",
          roles: [],
          session: null,
        }
      case "member-session":
        return {
          tenantId: HOME_TENANT_ID,
          userId: "member-subject",
          subjectSpace: "idp",
          email: "m@corp.example",
          roles: [],
          session: session("member-subject", HOME_TENANT_ID),
        }
      case "foreign-owner-session":
        return {
          tenantId: HOME_TENANT_ID,
          userId: "foreign-owner",
          subjectSpace: "idp",
          email: "f@other.example",
          roles: [],
          session: session("foreign-owner", HOME_TENANT_ID),
        }
      case "owner-session":
        return {
          tenantId: HOME_TENANT_ID,
          userId: OWNER_SUBJECT,
          subjectSpace: "idp",
          email: "owner@corp.example",
          roles: [],
          session: session(OWNER_SUBJECT, HOME_TENANT_ID),
        }
    }
  },
}))
mock.module("#lib/server/session-store.ts", () => ({
  ...actualSessionStore,
  SessionStore: {
    ...actualSessionStore.SessionStore,
    setRlsBypass: async (_id: string, until: number | null) => {
      state.bypassWrites.push(until)
    },
  },
}))
mock.module("#lib/server/local-admin.ts", () => ({
  ...actualLocalAdmin,
  LocalAdmin: { ...actualLocalAdmin.LocalAdmin, verifyCurrentPassword: async () => state.passwordOk },
}))
mock.module("#lib/server/audit.ts", () => ({ ...actualAudit, auditLogRlsBypass: async () => undefined }))

const { DELETE, GET, POST } = await import("./+server")

const URL_PATH = "http://localhost/api/v1/admin/rls-bypass"

function post(body: unknown, csrf: string | null = CSRF) {
  const headers: Record<string, string> = { "content-type": "application/json" }
  if (csrf !== null) headers["x-csrf-token"] = csrf
  const request = new Request(URL_PATH, {
    method: "POST",
    headers,
    body: typeof body === "string" ? body : JSON.stringify(body),
  })
  return POST({ request, url: new URL(URL_PATH), params: {} } as never)
}

function disarm(csrf: string | null = CSRF) {
  const headers: Record<string, string> = {}
  if (csrf !== null) headers["x-csrf-token"] = csrf
  const request = new Request(URL_PATH, { method: "DELETE", headers })
  return DELETE({ request, url: new URL(URL_PATH), params: {} } as never)
}

function get() {
  return GET({ request: new Request(URL_PATH), url: new URL(URL_PATH), params: {} } as never)
}

beforeEach(() => {
  state.caller = "owner-session"
  state.bypassWrites.length = 0
  state.passwordOk = true
})

describe("/api/v1/admin/rls-bypass", () => {
  it("answers 401 without a credential", async () => {
    state.caller = "none"
    expect((await get()).status).toBe(401)
    expect((await disarm()).status).toBe(401)
    expect(state.bypassWrites).toEqual([])
  })

  it("answers 403 to a bearer caller, which has no interactive session", async () => {
    state.caller = "owner-bearer"
    expect((await disarm()).status).toBe(403)
    expect(state.bypassWrites).toEqual([])
  })

  it("answers 403 to a signed-in user who is not the owner", async () => {
    state.caller = "member-session"
    expect((await disarm()).status).toBe(403)
    expect(state.bypassWrites).toEqual([])
  })

  it("answers 403 to an owner of a foreign tenant", async () => {
    state.caller = "foreign-owner-session"
    expect((await disarm()).status).toBe(403)
    expect(state.bypassWrites).toEqual([])
  })

  it("requires a CSRF token in the hook and in the route", async () => {
    expect(requiresCsrfCheck("/api/v1/admin/rls-bypass", "POST")).toBe(true)
    expect(requiresCsrfCheck("/api/v1/admin/rls-bypass", "DELETE")).toBe(true)
    expect((await disarm(null)).status).toBe(403)
    expect((await disarm("wrong-token")).status).toBe(403)
    expect(state.bypassWrites).toEqual([])
  })

  it.each([
    ["an unknown field", { action: "arm" }],
    ["a body that is not JSON", "{"],
  ])("answers 400 to %s", async (_label, body) => {
    expect((await post(body)).status).toBe(400)
    expect(state.bypassWrites).toEqual([])
  })

  it("answers 403 reauthentication_required without a password and reauthentication_failed with a wrong one", async () => {
    const missing = await post({})
    expect(missing.status).toBe(403)
    expect(missing.headers.get("x-ellmgate-error-code")).toBe("reauthentication_required")
    state.passwordOk = false
    const wrong = await post({ password: "wrong" })
    expect(wrong.status).toBe(403)
    expect(wrong.headers.get("x-ellmgate-error-code")).toBe("reauthentication_failed")
    expect(state.bypassWrites).toEqual([])
  })

  it("arms and disarms for the owner", async () => {
    const armed = await post({ password: "correct horse" })
    expect(armed.status).toBe(200)
    const armedState = ((await armed.json()) as { data: { active: boolean; expiresAt: string } }).data
    expect(armedState.active).toBe(true)
    expect(armedState.expiresAt).toBe(new Date(state.bypassWrites[0] ?? 0).toISOString())
    expect((await disarm()).status).toBe(204)
    expect(state.bypassWrites.length).toBe(2)
    expect(state.bypassWrites[1]).toBeNull()
  })

  it("reports only the caller's own session state", async () => {
    const response = await get()
    expect(response.status).toBe(200)
    expect(((await response.json()) as { data: unknown }).data).toEqual({ active: false, expiresAt: null })
  })
})
