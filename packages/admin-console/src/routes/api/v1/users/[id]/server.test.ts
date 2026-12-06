import { ApiError } from "@vindcom/platform-core/http/api-error"
import { errorResponse as houseErrorResponse } from "@vindcom/platform-core/http/error-body"
import { describe, it, expect, mock, beforeEach } from "bun:test"

const TENANT = "a0000000-0000-1000-8000-000000000001"
const ADMIN_ID = "b0000000-0000-1000-8000-000000000002"
const TARGET_ID = "c0000000-0000-1000-8000-000000000003"

let authResult: { tenantId: string; userId: string; roles: string[] }
let existingUser: Record<string, unknown> | undefined
let deleteAttempted = false
let lastHolder = false
let guardedRemovals: string[] = []

mock.module("#lib/server/console-access-holders.ts", () => ({
  ConsoleAccessHolders: {
    serialise: async <T>(_tenantId: string, work: (tx: unknown) => Promise<T>): Promise<T> => work(null),
    guard: async (_tenantId: string, change: (state: string) => string) => {
      guardedRemovals.push(change("state"))
      if (lastHolder) throw new ApiError(409, "nobody could sign in", "console_access_last_holder")
    },
    withoutUser: (id: string) => () => `without:${id}`,
    withoutRole: () => (state: unknown) => state,
    withRole: () => (state: unknown) => state,
  },
}))
const enforcedTargets: Array<{ userId: string; action: string }> = []
let refuseTargets = false

mock.module("#lib/server/admin-target-authority.ts", () => ({
  AdminTargetAuthority: {
    CODE: "admin_user_change_forbidden",
    enforce: async (_auth: unknown, _request: Request, userId: string, action: string) => {
      enforcedTargets.push({ userId, action })
      if (refuseTargets) {
        const { ApiError: Refusal } = await import("@vindcom/platform-core/http/api-error")
        throw new Refusal(403, "Only a Global Administrator can change this user.", "admin_user_change_forbidden")
      }
    },
  },
}))

mock.module("#lib/server/auth.ts", () => ({
  requireAuth: async () => authResult,
  requireRole: async () => authResult,
}))

mock.module("#lib/server/audit.ts", () => ({
  auditLog: async () => undefined,
}))

mock.module("#lib/server/api-utils.ts", () => ({
  apiErrorResponse: houseErrorResponse,
  ApiError,
  parseBody: async (request: Request, schema: { parse: (v: unknown) => unknown }) => {
    const raw = await request.json()
    return schema.parse(raw)
  },
  parseInput: (schema: { parse: (v: unknown) => unknown }, raw: unknown) => schema.parse(raw),
  handleError: (e: unknown) => {
    const status = e instanceof ApiError ? e.status : 500
    const details = e instanceof ApiError ? e.details : undefined
    return new Response(JSON.stringify({ error: e instanceof Error ? e.message : "error", details }), {
      status,
      headers: { "content-type": "application/json" },
    })
  },
}))

mock.module("#db", () => ({
  db: () => ({
    select: () => ({
      from: () => ({
        where: () => ({
          limit: () => Promise.resolve(existingUser ? [existingUser] : []),
        }),
      }),
    }),
    delete: () => ({
      where: () => {
        deleteAttempted = true
        return Promise.resolve()
      },
    }),
  }),
}))

const keyRevokingDeletes: Array<{ tenantId: string; userId: string }> = []
let deleteFailure: unknown = null
mock.module("#lib/server/enrollment/user-key-revocation.ts", () => ({
  deleteUserRevokingKeys: async (input: { tenantId: string; userId: string }) => {
    if (deleteFailure) throw deleteFailure
    deleteAttempted = true
    keyRevokingDeletes.push({ tenantId: input.tenantId, userId: input.userId })
    return true
  },
}))
mock.module("#lib/server/enrollment/admin-actor.ts", () => ({
  resolveAdminActor: async () => ({
    userUuid: ADMIN_ID,
    auditId: ADMIN_ID,
    email: null,
    authSource: "local",
    isOwner: false,
  }),
}))

const { DELETE } = await import("./+server")

function request(id: string) {
  return {
    request: new Request(`http://localhost/api/v1/users/${id}`, { method: "DELETE" }),
    params: { id },
  } as never
}

function baseUser(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    id: TARGET_ID,
    tenantId: TENANT,
    idpUserId: "oidc-subject-1",
    authSource: "oidc",
    isOwner: false,
    lastLoginAt: new Date(),
    ...overrides,
  }
}

describe("DELETE /api/v1/users/[id]", () => {
  beforeEach(() => {
    authResult = { tenantId: TENANT, userId: ADMIN_ID, roles: ["admin"] }
    deleteAttempted = false
    deleteFailure = null
  })

  it("refuses to delete an IdP-managed user who has actually signed in", async () => {
    existingUser = baseUser({ lastLoginAt: new Date() })
    const res = await DELETE(request(TARGET_ID))
    expect(res.status).toBe(400)
    expect(deleteAttempted).toBe(false)
    const body = await res.json()
    expect(JSON.stringify(body.details)).toContain("re-created on their next sign-in")
  })

  it("refuses to delete the last user who can sign in to the console", async () => {
    existingUser = baseUser({ lastLoginAt: null })
    lastHolder = true
    guardedRemovals = []
    const res = await DELETE(request(TARGET_ID))
    lastHolder = false
    expect(res.status).toBe(409)
    expect(guardedRemovals).toEqual([`without:${TARGET_ID}`])
    expect(deleteAttempted).toBe(false)
  })

  it("refuses a User Administrator deleting someone who can sign in to the console, before the last-holder check", async () => {
    existingUser = baseUser({ lastLoginAt: null })
    guardedRemovals = []
    refuseTargets = true
    const res = await DELETE(request(TARGET_ID))
    refuseTargets = false
    expect(res.status).toBe(403)
    expect(enforcedTargets.at(-1)).toEqual({ userId: TARGET_ID, action: "delete" })
    expect(guardedRemovals).toEqual([])
    expect(deleteAttempted).toBe(false)
  })

  it("allows deleting an IdP-managed user who has never signed in", async () => {
    existingUser = baseUser({ lastLoginAt: null })
    const res = await DELETE(request(TARGET_ID))
    expect(res.status).toBe(204)
    expect(await res.text()).toBe("")
    expect(deleteAttempted).toBe(true)
    expect(keyRevokingDeletes.at(-1)).toEqual({ tenantId: TENANT, userId: TARGET_ID })
  })

  it("maps a foreign-key refusal to 409 and lets any other database error surface as a server error", async () => {
    existingUser = baseUser({ lastLoginAt: null })
    deleteFailure = { cause: { code: "23503" } }
    const blocked = await DELETE(request(TARGET_ID))
    expect(blocked.status).toBe(409)
    expect((await blocked.json()).error).toContain("integration access keys")
    deleteFailure = new Error("connection reset")
    expect((await DELETE(request(TARGET_ID))).status).toBe(500)
  })

  it("still refuses to delete the owner even if they have never signed in", async () => {
    existingUser = baseUser({ lastLoginAt: null, isOwner: true })
    const res = await DELETE(request(TARGET_ID))
    expect(res.status).toBe(403)
    expect(deleteAttempted).toBe(false)
  })

  it("refuses to delete your own local account when the session names you by your sign-in subject", async () => {
    authResult = { tenantId: TENANT, userId: "local:admin@example.com", roles: ["admin"] }
    existingUser = baseUser({ id: ADMIN_ID, idpUserId: "local:admin@example.com", authSource: "local", lastLoginAt: null })
    const res = await DELETE(request(ADMIN_ID))
    expect(res.status).toBe(422)
    expect(((await res.json()) as { error: string }).error).toBe("You cannot delete your own account.")
    expect(deleteAttempted).toBe(false)
  })

  it("still refuses to delete your own account even if you have never signed in", async () => {
    existingUser = baseUser({ id: ADMIN_ID, lastLoginAt: null })
    const res = await DELETE(request(ADMIN_ID))
    expect(res.status).toBe(422)
    expect(((await res.json()) as { error: string }).error).toBe("You cannot delete your own account.")
    expect(deleteAttempted).toBe(false)
  })
})
