import { beforeEach, describe, expect, mock, test } from "bun:test"
import { ApiError } from "#lib/server/api-utils.ts"

const TENANT = "a0000000-0000-4000-8000-000000000001"
const FOREIGN_TENANT = "b0000000-0000-4000-8000-000000000002"
const ADMIN_UUID = "c0000000-0000-4000-8000-000000000003"
const ROW_ID = "d0000000-0000-4000-8000-000000000004"
const CSRF = "csrf-token-value"
const ON_TAG = '"on-version"'
const OFF_TAG = '"off-version"'

type AuthMode = "ok" | "unauthenticated" | "forbidden"
type View = { pagePreviewsToModel: boolean; updatedAt: string | null }
type Precondition = { kind: "any" } | { kind: "tags"; tags: readonly { weak: boolean; opaque: string }[] }

const state = {
  auth: "ok" as AuthMode,
  session: true,
  stored: { pagePreviewsToModel: true, updatedAt: null } as View,
}
const required: unknown[] = []
const saved: Array<{ tenantId: string; update: Record<string, unknown>; updatedBy: string | null }> = []
const audits: Array<Record<string, unknown>> = []
const published: Array<{ tenantId: string; source: string }> = []

const tagOf = (view: View): string => (view.pagePreviewsToModel ? ON_TAG : OFF_TAG)

mock.module("#lib/server/auth.ts", () => ({
  requireRole: async (_request: Request, permission: unknown) => {
    required.push(permission)
    if (state.auth === "unauthenticated") throw new ApiError(401, "Authentication failed")
    if (state.auth === "forbidden") throw new ApiError(403, "Insufficient permissions")
    return {
      tenantId: TENANT,
      userId: "admin-sub",
      email: "admin@example.com",
      roles: [],
      session: state.session ? { id: "s", csrfToken: CSRF } : null,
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

mock.module("#lib/server/config-publisher.ts", () => ({
  ConfigPublisher: {
    publishConfigChanged: async (tenantId: string, source: string) => {
      published.push({ tenantId, source })
    },
  },
}))

mock.module("#lib/server/enrollment/admin-actor.ts", () => ({
  resolveAdminActor: async () => ({
    userUuid: ADMIN_UUID,
    auditId: ADMIN_UUID,
    email: "admin@example.com",
    authSource: "oidc",
    isOwner: false,
  }),
}))

mock.module("#lib/server/document-settings-store.ts", () => ({
  readDocumentSettings: async () => ({ view: state.stored, etag: tagOf(state.stored) }),
  saveDocumentSettings: async (
    tenantId: string,
    precondition: Precondition,
    update: { pagePreviewsToModel: boolean },
    updatedBy: string | null,
  ) => {
    const current = tagOf(state.stored)
    if (precondition.kind === "tags" && !precondition.tags.some((tag) => tag.opaque === current)) {
      throw new ApiError(412, "The resource changed since it was read", "precondition_failed")
    }
    saved.push({ tenantId, update, updatedBy })
    const before = state.stored
    state.stored = { pagePreviewsToModel: update.pagePreviewsToModel, updatedAt: "2026-12-07T00:00:00.000Z" }
    return { view: state.stored, etag: tagOf(state.stored), rowId: ROW_ID, before }
  },
}))

const { GET, PATCH } = await import("./+server")

function patch(body: unknown, options: { csrf?: string | null; ifMatch?: string | null } = {}): Promise<Response> {
  const headers = new Headers({ "content-type": "application/json" })
  const csrf = options.csrf === undefined ? CSRF : options.csrf
  const ifMatch = options.ifMatch === undefined ? ON_TAG : options.ifMatch
  if (csrf) headers.set("x-csrf-token", csrf)
  if (ifMatch) headers.set("if-match", ifMatch)
  return PATCH({
    request: new Request("https://console.example.com/api/v1/document-settings", {
      method: "PATCH",
      headers,
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
  } as never)
}

function get(): Promise<Response> {
  return GET({ request: new Request("https://console.example.com/api/v1/document-settings") } as never)
}

const OFF = { pagePreviewsToModel: false }

describe("/api/v1/document-settings", () => {
  beforeEach(() => {
    state.auth = "ok"
    state.session = true
    state.stored = { pagePreviewsToModel: true, updatedAt: null }
    required.length = 0
    saved.length = 0
    audits.length = 0
    published.length = 0
  })

  test("returns 401 without a session or bearer", async () => {
    state.auth = "unauthenticated"
    expect((await get()).status).toBe(401)
    expect((await patch(OFF)).status).toBe(401)
    expect(saved).toHaveLength(0)
  })

  test("returns 403 without the permission", async () => {
    state.auth = "forbidden"
    expect((await get()).status).toBe(403)
    expect((await patch(OFF)).status).toBe(403)
    expect(saved).toHaveLength(0)
  })

  test("reads with a security reader permission and writes only with manage_security", async () => {
    await get()
    await patch(OFF)
    expect(required).toEqual([["manage_security", "view_configuration"], "manage_security"])
  })

  test("refuses a cookie-session write without the CSRF token", async () => {
    expect((await patch(OFF, { csrf: null })).status).toBe(403)
    expect((await patch(OFF, { csrf: "forged" })).status).toBe(403)
    expect(saved).toHaveLength(0)
    expect(audits).toHaveLength(0)
    expect(published).toHaveLength(0)
  })

  test("accepts a bearer write without a CSRF token", async () => {
    state.session = false
    expect((await patch(OFF, { csrf: null })).status).toBe(200)
    expect(saved).toHaveLength(1)
  })

  test("serves the stored setting with its version and no-store", async () => {
    const response = await get()
    expect(response.status).toBe(200)
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect(response.headers.get("etag")).toBe(ON_TAG)
    expect((await response.json()).data).toEqual({ pagePreviewsToModel: true, updatedAt: null })
  })

  test("saves the switch for the caller's own tenant and records the administrator", async () => {
    const response = await patch(OFF)
    expect(response.status).toBe(200)
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect(response.headers.get("etag")).toBe(OFF_TAG)
    expect(saved).toEqual([{ tenantId: TENANT, update: OFF, updatedBy: ADMIN_UUID }])
    expect((await response.json()).data).toEqual({ pagePreviewsToModel: false, updatedAt: "2026-12-07T00:00:00.000Z" })
  })

  test("rejects a body that is not the strict update shape", async () => {
    const cases: unknown[] = [
      {},
      { pagePreviewsToModel: "false" },
      { pagePreviewsToModel: 0 },
      { pagePreviewsToModel: null },
      { pagePreviewsToModel: false, tenantId: FOREIGN_TENANT },
      { pagePreviewsToModel: false, maxPages: 10 },
      [false],
      "{",
    ]
    for (const body of cases) {
      expect({ body, status: (await patch(body)).status }).toEqual({ body, status: 400 })
    }
    expect(saved).toHaveLength(0)
    expect(audits).toHaveLength(0)
    expect(published).toHaveLength(0)
  })

  test("requires If-Match and refuses a stale version", async () => {
    expect((await patch(OFF, { ifMatch: null })).status).toBe(428)
    expect((await patch(OFF, { ifMatch: "not-a-tag" })).status).toBe(400)
    expect((await patch(OFF, { ifMatch: OFF_TAG })).status).toBe(412)
    expect(saved).toHaveLength(0)
    expect(published).toHaveLength(0)
  })

  test("audits the changed field names without their values", async () => {
    await patch(OFF)
    expect(audits).toEqual([
      expect.objectContaining({
        status: 200,
        resource: "document_settings",
        resourceId: ROW_ID,
        action: "document_settings.updated",
        forceLog: true,
        details: { change: { v: 1, fields: ["pagePreviewsToModel"], masked: [] } },
      }),
    ])
  })

  test("tells connected devices to refetch their configuration after a save", async () => {
    await patch(OFF)
    expect(published).toEqual([{ tenantId: TENANT, source: "document-settings" }])
  })
})
