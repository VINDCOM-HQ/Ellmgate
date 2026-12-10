import { beforeEach, describe, expect, mock, test } from "bun:test"

const TENANT = "11111111-1111-4111-8111-111111111111"
const BUMPED_AT = new Date("2026-10-22T05:00:01.000Z")
const USER = "a1b2c3d4-0000-4000-8000-00000000a001"

const state = {
  existing: { id: USER, tenantId: TENANT, idpUserId: "sub", authSource: "oidc", enabled: true } as Record<
    string,
    unknown
  >,
  updated: 1,
  offboarded: [] as { tenantId: string; userId: string; inTx: boolean }[],
  inTx: false,
  setValues: [] as Record<string, unknown>[],
  revocations: [] as { tenantId: string; userUuid: string; subjects: readonly string[] }[],
  audits: [] as { action?: string; resourceId?: string; details?: Record<string, unknown> }[],
  revocationResult: { sessionsRevoked: 2, refreshTokensRevoked: 1 } as {
    sessionsRevoked: number | null
    refreshTokensRevoked: number | null
  },
}

mock.module("#lib/server/console-access-holders.ts", () => ({
  ConsoleAccessHolders: {
    serialise: async <T>(_tenantId: string, work: (tx: unknown) => Promise<T>): Promise<T> =>
      (await import("#db")).db().transaction(work as (tx: unknown) => Promise<unknown>) as Promise<T>,
    guard: async () => undefined,
    withoutUser: () => (state: unknown) => state,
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
  requireRole: async () => ({ tenantId: TENANT, userId: "admin", email: "a@example.com", roles: [], session: null }),
  requireAnyPermission: async () => ({ tenantId: TENANT }),
  requireAuth: async () => ({ tenantId: TENANT }),
  validateCsrf: () => {},
}))
mock.module("#lib/server/audit.ts", () => ({
  auditLog: async (
    _auth: unknown,
    _request: Request,
    _status: number,
    options?: { action?: string; resourceId?: string; details?: Record<string, unknown> },
  ) => {
    state.audits.push({ ...options })
  },
}))
mock.module("#lib/server/user-credential-revocation.ts", () => ({
  revokeUserCredentials: async (input: { tenantId: string; userUuid: string; subjects: readonly string[] }) => {
    state.revocations.push(input)
    return state.revocationResult
  },
}))
mock.module("#lib/server/enrollment/user-key-revocation.ts", () => ({ deleteUserRevokingKeys: async () => true }))
mock.module("#lib/server/enrollment/admin-actor.ts", () => ({
  resolveAdminActor: async () => ({ userUuid: null, auditId: TENANT, email: null, authSource: null, isOwner: false }),
}))
mock.module("#lib/server/enrollment/revocation-events.ts", () => ({
  recordBotRevocation: async (tenantId: string, revocation: { userId: string }) => {
    state.offboarded.push({ tenantId, userId: revocation.userId, inTx: state.inTx })
  },
}))

const updateChain = {
  set: (values: Record<string, unknown>) => {
    state.setValues.push(values)
    return updateChain
  },
  where: () => updateChain,
  returning: async () =>
    Array.from({ length: state.updated }, () => ({
      id: USER,
      enabled: !("enabled" in (state.setValues.at(-1) ?? {})) || state.setValues.at(-1)?.enabled === true,
      credentialVersion: 7,
      tokensValidAfter: BUMPED_AT,
    })),
}
mock.module("#db", () => ({
  withTenantDbTransaction: async () => undefined,
  db: () => ({
    select: () => ({ from: () => ({ where: () => ({ limit: async () => [state.existing] }) }) }),
    transaction: async (run: (tx: unknown) => Promise<unknown>) => {
      state.inTx = true
      try {
        return await run({ update: () => updateChain })
      } finally {
        state.inTx = false
      }
    },
  }),
}))

const { PATCH } = await import("./+server")

function patch(body: unknown) {
  const request = new Request(`https://console.example.com/api/v1/users/${USER}`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  })
  return PATCH({ request, params: { id: USER } } as never)
}

beforeEach(() => {
  state.existing = { id: USER, tenantId: TENANT, idpUserId: "sub", authSource: "oidc", enabled: true }
  state.updated = 1
  state.offboarded = []
  state.setValues = []
  state.revocations = []
  state.audits = []
  state.revocationResult = { sessionsRevoked: 2, refreshTokensRevoked: 1 }
})

describe("PATCH /api/v1/users/{id} offboards bot access when a user is disabled", () => {
  test("disabling records user_offboarded inside the update transaction", async () => {
    expect((await patch({ enabled: false })).status).toBe(200)
    expect(state.offboarded).toEqual([{ tenantId: TENANT, userId: USER, inTx: true }])
  })

  test("a User Administrator cannot disable or enable someone who can sign in to the console", async () => {
    refuseTargets = true
    const disabled = await patch({ enabled: false })
    state.existing = { ...state.existing, enabled: false }
    const enabled = await patch({ enabled: true })
    refuseTargets = false
    expect(disabled.status).toBe(403)
    expect(enabled.status).toBe(403)
    expect(enforcedTargets.slice(-2).map((entry) => entry.action)).toEqual(["disable", "enable"])
    expect(state.offboarded).toEqual([])
  })

  test("enabling, or disabling an already disabled user, records nothing", async () => {
    await patch({ enabled: true })
    state.existing = { ...state.existing, enabled: false }
    await patch({ enabled: false })
    expect(state.offboarded).toEqual([])
  })
})

describe("PATCH /api/v1/users/{id} revokes sign-ins and agent tokens when a user is disabled", () => {
  test("disabling bumps the credential version and epoch in the same update and revokes sessions and refresh tokens", async () => {
    expect((await patch({ enabled: false })).status).toBe(200)
    const values = state.setValues[0] ?? {}
    expect(values.enabled).toBe(false)
    expect("credentialVersion" in values).toBe(true)
    expect("tokensValidAfter" in values).toBe(true)
    expect(state.revocations).toEqual([{ tenantId: TENANT, userUuid: USER, subjects: [USER, "sub"] }])
  })

  test("the disable is audited with the revocation counts, the new version and the epoch from the database", async () => {
    await patch({ enabled: false })
    expect(state.audits).toHaveLength(1)
    expect(state.audits[0]).toMatchObject({
      action: "user.disable",
      resourceId: USER,
      details: {
        sessionsRevoked: 2,
        refreshTokensRevoked: 1,
        credentialVersion: 7,
        tokensValidAfter: BUMPED_AT.toISOString(),
        change: {
          v: 1,
          fields: ["enabled", "credentialVersion", "tokensValidAfter"],
          masked: ["credentialVersion", "tokensValidAfter"],
        },
      },
    })
  })

  test("the response never exposes the credential version or epoch", async () => {
    const body = (await (await patch({ enabled: false })).json()) as { data: Record<string, unknown> }
    expect(body.data.id).toBe(USER)
    expect("credentialVersion" in body.data).toBe(false)
    expect("tokensValidAfter" in body.data).toBe(false)
  })

  test("a revocation failure is audited but the disable stands, because the version refuses old credentials", async () => {
    state.revocationResult = { sessionsRevoked: null, refreshTokensRevoked: null }
    expect((await patch({ enabled: false })).status).toBe(200)
    expect(state.audits[0]?.details).toMatchObject({
      sessionsRevoked: 0,
      sessionRevocationFailed: true,
      refreshTokensRevoked: 0,
      refreshTokenRevocationFailed: true,
    })
  })

  test("enabling, or disabling an already disabled user, neither bumps the version nor revokes", async () => {
    await patch({ enabled: true })
    state.existing = { ...state.existing, enabled: false }
    await patch({ enabled: false })
    expect(state.setValues.every((values) => !("credentialVersion" in values))).toBe(true)
    expect(state.revocations).toEqual([])
  })

  test("re-enabling is awaited and audited as user.enable on the user", async () => {
    state.existing = { ...state.existing, enabled: false }
    expect((await patch({ enabled: true })).status).toBe(200)
    expect(state.audits).toEqual([
      expect.objectContaining({
        action: "user.enable",
        resource: "user",
        resourceId: USER,
        details: { change: expect.objectContaining({ v: 1, fields: expect.arrayContaining(["enabled"]) }) },
      }),
    ])
  })
})
