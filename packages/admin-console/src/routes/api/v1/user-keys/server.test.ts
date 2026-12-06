import { afterAll, beforeEach, describe, expect, it, mock } from "bun:test"
import { ApiError } from "#lib/server/api-utils.ts"
import * as actualAuth from "#lib/server/auth.ts"
import * as actualGatewayPollers from "#lib/server/enrollment/gateway-pollers.ts"

const TENANT = "a0000000-0000-1000-8000-000000000001"
const FOREIGN_TENANT = "b0000000-0000-1000-8000-000000000002"
const ACTIVATION = "6f1c2d3e-4b5a-4c6d-9e7f-8a9b0c1d2e3f"
const FOREIGN_ACTIVATION = "7f1c2d3e-4b5a-4c6d-9e7f-8a9b0c1d2e3f"
const KEY = "8f1c2d3e-4b5a-4c6d-9e7f-8a9b0c1d2e3f"
const FOREIGN_KEY = "9f1c2d3e-4b5a-4c6d-9e7f-8a9b0c1d2e3f"
const USER = "a1111111-1111-4111-8111-111111111111"
const FOREIGN_USER = "b1111111-1111-4111-8111-111111111111"
const OWNER = "d0000000-0000-4000-8000-00000000000a"
const CSRF = "c".repeat(64)

type Auth = {
  tenantId: string
  userId: string
  email: string
  roles: string[]
  session: { csrfToken: string; createdAt?: number } | null
}

let authResult: Auth
let authFailure: ApiError | null
let rateAllowed: boolean
let feedStatus: { state: "confirmed" | "stale" | "never" | "unknown"; lastPollAt: string | null }
let enforcing: boolean
let isOwner: boolean
let passwordOk: boolean
const calls: Array<{ name: string; input: Record<string, unknown> }> = []

const activations: Record<string, string> = { [ACTIVATION]: TENANT, [FOREIGN_ACTIVATION]: FOREIGN_TENANT }
const keys: Record<string, string> = { [KEY]: TENANT, [FOREIGN_KEY]: FOREIGN_TENANT }
const users: Record<string, string> = { [USER]: TENANT, [FOREIGN_USER]: FOREIGN_TENANT }

mock.module("#lib/server/auth.ts", () => ({
  ...actualAuth,
  requireRole: async () => {
    if (authFailure) throw authFailure
    return authResult
  },
}))
mock.module("#lib/server/enrollment/admin-actor.ts", () => ({
  resolveAdminActor: async () => ({
    userUuid: OWNER,
    auditId: OWNER,
    email: "o@example.test",
    authSource: "local",
    isOwner,
  }),
}))
mock.module("#lib/server/enrollment/rate-limits.ts", () => ({
  trustedClientAddress: () => "198.51.100.7",
  allowEnrollmentRequest: async () => rateAllowed,
}))
mock.module("#lib/server/local-admin.ts", () => ({ LocalAdmin: { verifyCurrentPassword: async () => passwordOk } }))
mock.module("#lib/server/rate-limiters.ts", () => ({
  consumePasswordGrantAttempt: async () => true,
  appSignInAttempt: async () => ({ allowed: true }),
}))
mock.module("#lib/server/server-logger.ts", () => ({
  logger: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} },
}))
let identityProvider: Record<string, unknown> | null = null
mock.module("#lib/server/identity-provider-store.ts", () => ({
  IdentityProviderStore: { readForGateway: async () => identityProvider },
}))
let pollers: Array<{ replica: string; capabilities: string[]; lastSeenMs: number }> | null = []
const realGatewayPollers = { ...actualGatewayPollers }
mock.module("#lib/server/enrollment/gateway-pollers.ts", () => ({
  ...realGatewayPollers,
  readGatewayPollers: async () => pollers,
  allRecentPollersEnforce: (list: Array<{ capabilities: string[] }>) =>
    list.length > 0 && list.every((poller) => poller.capabilities.includes("device-assertion-v1")),
  allRecentPollersSupportReport: (list: Array<{ capabilities: string[] }>) =>
    list.length > 0 && list.every((poller) => poller.capabilities.includes("device-policy-report-v1")),
}))
mock.module("#lib/server/enrollment/would-refuse.ts", () => ({
  wouldRefuseCounts: async (tenantId: string) => {
    calls.push({ name: "would-refuse", input: { tenantId } })
    return {
      windowDays: 7,
      users: 2,
      reasons: { noProof: 1, asserted: 1, attestationStale: 0, noMak: 0, machineProof: 0 },
    }
  },
}))
mock.module("#lib/server/enrollment/gateway-feed-poll.ts", () => ({
  readGatewayFeedStatus: async () => feedStatus,
}))
mock.module("#lib/server/enrollment/user-key-policy.ts", () => ({
  loadUserKeyPolicy: async () => ({
    requireEnrolledDeviceMode: enforcing ? "enforce" : "off",
    userKeyCapDefault: 25,
    userKeyDormantDays: 90,
    attestationMaxAgeHours: 24,
  }),
}))
mock.module("#lib/server/enrollment/user-key-pages.ts", () => ({
  userKeyPage: async (tenantId: string, activationId: string, query: Record<string, unknown>) => {
    calls.push({ name: "list", input: { tenantId, activationId, ...query } })
    return activations[activationId] === tenantId ? { data: [], nextCursor: null } : null
  },
  userKeyBlockPage: async (tenantId: string, activationId: string, query: Record<string, unknown>) => {
    calls.push({ name: "list-blocks", input: { tenantId, activationId, ...query } })
    return activations[activationId] === tenantId ? { data: [], nextCursor: null } : null
  },
}))
mock.module("#lib/server/enrollment/user-key-admin.ts", () => ({
  setActivationUserKeyCap: async (input: { tenantId: string; activationId: string; cap: number | null }) => {
    calls.push({ name: "cap", input })
    return activations[input.activationId] === input.tenantId ? { previous: null, cap: input.cap } : null
  },
  userInTenant: async (tenantId: string, userId: string) => users[userId] === tenantId,
  enrolledDeviceReadiness: async (tenantId: string) => {
    calls.push({ name: "readiness", input: { tenantId } })
    return {
      windowDays: 7,
      counts: { attestedFresh: 1, attestedStale: 0, asserted: 2, userEnrollment: 0, proofLess: 3 },
      refusedUsers: 5,
      deviceSessions: { attestedFresh: 1, attestedStale: 0, asserted: 3, userEnrollment: 0, proofLess: 4 },
    }
  },
  updateUserKeySettings: async (input: {
    changes: Record<string, unknown>
    authorise: (before: Record<string, unknown>) => Promise<void>
  }) => {
    await input.authorise({
      requireEnrolledDeviceMode: enforcing ? "enforce" : "off",
      userKeyCapDefault: 25,
      userKeyDormantDays: 90,
      attestationMaxAgeHours: 24,
    })
    calls.push({ name: "settings", input })
  },
}))
mock.module("#lib/server/enrollment/user-key-revocation.ts", () => ({
  revokeUserKeyByAdmin: async (input: { tenantId: string; userKeyId: string; block: boolean }) => {
    calls.push({ name: "revoke", input })
    return keys[input.userKeyId] === input.tenantId
      ? { found: true, revoked: true, blocked: input.block, activationId: ACTIVATION, userId: USER }
      : { found: false }
  },
  revokeUserKeysForUser: async (input: Record<string, unknown>) => {
    calls.push({ name: "revoke-user", input })
    return 2
  },
  clearUserKeyBlock: async (input: { tenantId: string; activationId: string }) => {
    calls.push({ name: "unblock", input })
    return activations[input.activationId] === input.tenantId
  },
}))

const userKeys = await import("../enrollment-activations/[id]/user-keys/+server")
const cap = await import("../enrollment-activations/[id]/user-key-cap/+server")
const blocks = await import("../enrollment-activations/[id]/user-key-blocks/[userId]/+server")
const blockList = await import("../enrollment-activations/[id]/user-key-blocks/+server")
const revokeOne = await import("./[id]/revocation/+server")
const revokeUser = await import("../user-key-revocations/+server")
const readiness = await import("../enrolled-device-readiness/+server")
const settings = await import("../user-key-settings/+server")

function request(method: string, body?: unknown, headers: Record<string, string> = {}): Request {
  return new Request("https://console.example.com/api/v1/enrollments/x", {
    method,
    headers: { "content-type": "application/json", ...headers },
    ...(body === undefined ? {} : { body: typeof body === "string" ? body : JSON.stringify(body) }),
  })
}

const event = (req: Request, params: Record<string, string> = {}, url = req.url) =>
  ({ request: req, params, url: new URL(url) }) as never

beforeEach(() => {
  authResult = { tenantId: TENANT, userId: "admin-subject", email: "a@example.test", roles: ["admin"], session: null }
  authFailure = null
  rateAllowed = true
  feedStatus = { state: "never", lastPollAt: null }
  identityProvider = null
  pollers = [
    { replica: "0b6a3c1e-2d4f-4a5b-8c6d-7e8f9a0b1c2d", capabilities: ["device-assertion-v1"], lastSeenMs: Date.now() },
  ]
  enforcing = false
  isOwner = true
  passwordOk = true
  calls.length = 0
})

afterAll(() => mock.restore())

describe("user-key admin endpoints: authentication and authorisation", () => {
  const mutations = () => [
    () => cap.PATCH(event(request("PATCH", { cap: 5 }), { id: ACTIVATION })),
    () => blocks.DELETE(event(request("DELETE"), { id: ACTIVATION, userId: USER })),
    () => revokeOne.POST(event(request("POST", { block: true }), { id: KEY })),
    () => revokeUser.POST(event(request("POST", { scope: "user", userId: USER }))),
    () => settings.PATCH(event(request("PATCH", { userKeyCapDefault: 10 }))),
  ]
  const reads = () => [
    () => userKeys.GET(event(request("GET"), { id: ACTIVATION })),
    () => blockList.GET(event(request("GET"), { id: ACTIVATION })),
    () => readiness.GET(event(request("GET"))),
    () => settings.GET(event(request("GET"))),
  ]

  it("401 without authentication and 403 without the admin permission on every endpoint", async () => {
    for (const status of [401, 403]) {
      authFailure = new ApiError(status, "denied")
      for (const run of [...mutations(), ...reads()]) expect((await run()).status).toBe(status)
    }
    expect(calls).toEqual([])
  })

  it("browser sessions need a matching CSRF token for every mutation", async () => {
    authResult = { ...authResult, session: { csrfToken: CSRF } }
    for (const run of mutations()) expect((await run()).status).toBe(403)
    expect(calls).toEqual([])
    const ok = await revokeOne.POST(event(request("POST", { block: true }, { "x-csrf-token": CSRF }), { id: KEY }))
    expect(ok.status).toBe(200)
  })

  it("mutations are rate limited", async () => {
    rateAllowed = false
    for (const run of mutations()) expect((await run()).status).toBe(429)
    expect(calls).toEqual([])
  })

  it("every response is no-store", async () => {
    for (const run of [...mutations(), ...reads()]) expect((await run()).headers.get("cache-control")).toBe("no-store")
  })
})

describe("user-key admin endpoints: foreign-tenant negative controls (IDOR)", () => {
  it("foreign activation, key and user ids are 404 and act on the caller's tenant only", async () => {
    expect((await userKeys.GET(event(request("GET"), { id: FOREIGN_ACTIVATION }))).status).toBe(404)
    expect((await blockList.GET(event(request("GET"), { id: FOREIGN_ACTIVATION }))).status).toBe(404)
    expect((await cap.PATCH(event(request("PATCH", { cap: 5 }), { id: FOREIGN_ACTIVATION }))).status).toBe(404)
    expect((await blocks.DELETE(event(request("DELETE"), { id: FOREIGN_ACTIVATION, userId: USER }))).status).toBe(404)
    expect((await revokeOne.POST(event(request("POST", {}), { id: FOREIGN_KEY }))).status).toBe(404)
    expect((await revokeUser.POST(event(request("POST", { scope: "user", userId: FOREIGN_USER })))).status).toBe(404)
    expect(calls.every((call) => call.input.tenantId === TENANT)).toBe(true)
    expect(calls.some((call) => call.name === "revoke-user")).toBe(false)
  })
})

describe("user-key admin endpoints: input validation", () => {
  it("malformed ids, bodies and queries are 400", async () => {
    expect((await userKeys.GET(event(request("GET"), { id: "../x" }))).status).toBe(400)
    expect(
      (await userKeys.GET(event(request("GET"), { id: ACTIVATION }, "https://c.example/x?status=paused"))).status,
    ).toBe(400)
    expect((await blockList.GET(event(request("GET"), { id: "../x" }))).status).toBe(400)
    for (const query of ["limit=0", "limit=501", "cursor=bad%20cursor", "keys=all"]) {
      const url = `https://c.example/x?${query}`
      expect((await userKeys.GET(event(request("GET"), { id: ACTIVATION }, url))).status).toBe(400)
      expect((await blockList.GET(event(request("GET"), { id: ACTIVATION }, url))).status).toBe(400)
    }
    for (const body of [{ cap: 0 }, { cap: 1001 }, { cap: "5" }, {}, { cap: 5, extra: 1 }]) {
      expect((await cap.PATCH(event(request("PATCH", body), { id: ACTIVATION }))).status).toBe(400)
    }
    expect((await revokeOne.POST(event(request("POST", { block: "yes" }), { id: KEY }))).status).toBe(400)
    expect((await revokeOne.POST(event(request("POST", "{"), { id: KEY }))).status).toBe(400)
    expect((await revokeUser.POST(event(request("POST", { scope: "all" })))).status).toBe(400)
    expect((await settings.PATCH(event(request("PATCH", { userKeyDormantDays: 3 })))).status).toBe(400)
    expect((await blocks.DELETE(event(request("DELETE"), { id: ACTIVATION, userId: "x" }))).status).toBe(400)
    expect(calls).toEqual([])
  })
})

describe("user-key admin endpoints: behaviour", () => {
  it("clearing a block answers 204 with no body", async () => {
    const response = await blocks.DELETE(event(request("DELETE"), { id: ACTIVATION, userId: USER }))
    expect(response.status).toBe(204)
    expect(await response.text()).toBe("")
    expect(response.headers.get("cache-control")).toBe("no-store")
  })

  it("revoking one key blocks by default and can skip the block", async () => {
    const blocked = await (await revokeOne.POST(event(request("POST"), { id: KEY }))).json()
    expect(blocked.data).toMatchObject({ revoked: true, blocked: true })
    const unblocked = await (await revokeOne.POST(event(request("POST", { block: false }), { id: KEY }))).json()
    expect(unblocked.data.blocked).toBe(false)
  })

  it("revoking a user's keys never blocks and needs no step-up", async () => {
    isOwner = false
    const response = await revokeUser.POST(event(request("POST", { scope: "user", userId: USER })))
    expect(response.status).toBe(200)
    expect(calls.at(-1)).toMatchObject({ name: "revoke-user", input: { reason: "admin", userId: USER } })
  })

  it("lists keys with an optional status filter and reports readiness", async () => {
    expect(
      (await userKeys.GET(event(request("GET"), { id: ACTIVATION }, "https://c.example/x?status=active"))).status,
    ).toBe(200)
    expect(calls.at(-1)).toMatchObject({ name: "list", input: { status: "active", limit: 100 } })
    const page = await userKeys.GET(event(request("GET"), { id: ACTIVATION }))
    expect(await page.json()).toEqual({ data: [], nextCursor: null })
    const blockPage = await blockList.GET(event(request("GET"), { id: ACTIVATION }, "https://c.example/x?limit=5"))
    expect(await blockPage.json()).toEqual({ data: [], nextCursor: null })
    expect(calls.at(-1)).toMatchObject({ name: "list-blocks", input: { limit: 5 } })
    const body = await (await readiness.GET(event(request("GET")))).json()
    expect(body.data.counts.proofLess).toBe(3)
    expect(body.data.refusedUsers).toBe(5)
    expect(body.data.deviceSessions.asserted).toBe(3)
    expect(body.data.gateway.state).toBe("never")
    expect(body.data.gateway.lastPollAt).toBeNull()
    expect(body.data.gateway.pollers).toHaveLength(1)
    expect(body.data.gateway.pollers[0].deviceEnforcement).toBe(true)
    expect(body.data.gateway.pollers[0].reportMode).toBe(false)
    expect(body.data.wouldRefuse.users).toBe(2)
    expect(calls).toContainEqual({ name: "would-refuse", input: { tenantId: TENANT } })
  })

  it("reports when a gateway last polled the version 2 revocation feed", async () => {
    feedStatus = { state: "confirmed", lastPollAt: "2027-01-15T08:00:00.000Z" }
    const body = await (await readiness.GET(event(request("GET")))).json()
    expect(body.data.gateway).toMatchObject({ state: "confirmed", lastPollAt: "2027-01-15T08:00:00.000Z" })
  })
})

describe("widening the attestation window needs the owner's step-up", () => {
  it("refuses a wider window without step-up and accepts a narrower one", async () => {
    isOwner = false
    expect((await settings.PATCH(event(request("PATCH", { attestationMaxAgeHours: 48 })))).status).toBe(403)
    expect(calls.filter((call) => call.name === "settings")).toEqual([])
    expect((await settings.PATCH(event(request("PATCH", { attestationMaxAgeHours: 12 })))).status).toBe(200)
  })
})

describe("Require enrolled device needs gateway confirmation to turn on and step-up to turn off", () => {
  for (const state of ["never", "stale", "unknown"] as const) {
    it(`cannot be turned on while the gateway feed state is ${state}`, async () => {
      feedStatus = { state, lastPollAt: state === "stale" ? "2027-01-15T07:00:00.000Z" : null }
      const response = await settings.PATCH(event(request("PATCH", { requireEnrolledDeviceMode: "enforce" })))
      expect(response.status).toBe(409)
      expect((await response.json()).error.code).toBe("gateway_enforcement_unconfirmed")
      expect(calls.filter((call) => call.name === "settings")).toEqual([])
    })
  }

  it("turns on once a gateway polled the version 2 feed in the last five minutes, through the audited settings service", async () => {
    feedStatus = { state: "confirmed", lastPollAt: "2027-01-15T08:00:00.000Z" }
    expect((await settings.PATCH(event(request("PATCH", { requireEnrolledDeviceMode: "enforce" })))).status).toBe(200)
    expect(calls.at(-1)).toMatchObject({
      name: "settings",
      input: { changes: { requireEnrolledDeviceMode: "enforce" } },
    })
  })

  it("cannot be turned on while any recently polling gateway lacks device enforcement or pollers are unknown", async () => {
    feedStatus = { state: "confirmed", lastPollAt: "2027-01-15T08:00:00.000Z" }
    pollers = [
      {
        replica: "0b6a3c1e-2d4f-4a5b-8c6d-7e8f9a0b1c2d",
        capabilities: ["device-assertion-v1"],
        lastSeenMs: Date.now(),
      },
      { replica: "legacy:abc", capabilities: [], lastSeenMs: Date.now() },
    ]
    const old = await settings.PATCH(event(request("PATCH", { requireEnrolledDeviceMode: "enforce" })))
    expect(old.status).toBe(409)
    expect((await old.json()).error.code).toBe("gateway_enforcement_unconfirmed")
    pollers = null
    expect((await settings.PATCH(event(request("PATCH", { requireEnrolledDeviceMode: "enforce" })))).status).toBe(409)
    expect(calls.filter((call) => call.name === "settings")).toEqual([])
  })

  it("does not ask for gateway confirmation when the requirement is already on", async () => {
    enforcing = true
    expect((await settings.PATCH(event(request("PATCH", { requireEnrolledDeviceMode: "enforce" })))).status).toBe(200)
  })

  it("shows the first-party browser clients that stay exempt", async () => {
    const read = await (await settings.GET(event(request("GET")))).json()
    expect(read.data.exemptBrowserClients).toEqual([
      { issuer: "local", clientId: "ellmgate-console" },
      { issuer: "local", clientId: "ellmgate-console-chat" },
      { issuer: "local", clientId: "ellmgate-webui" },
    ])
    expect("requireEnrolledDeviceAvailable" in read.data).toBe(false)
    expect(read.data.enterpriseWebui).toBe("not_configured")
  })

  it("warns when Enterprise SSO has no dedicated WebUI client id and exempts it once one is set", async () => {
    identityProvider = {
      provider: "entra",
      adminClientId: "admin-app",
      agentClientIds: ["agent-app"],
      additionalAudiences: [],
      tenantDirectoryId: null,
      domain: null,
      discoveryUrl: null,
      claimUserId: null,
      enabled: true,
      webuiClientId: null,
    }
    const missing = await (await settings.GET(event(request("GET")))).json()
    expect(missing.data.enterpriseWebui).toBe("missing")
    expect(missing.data.exemptBrowserClients.map((client: { clientId: string }) => client.clientId)).not.toContain(
      "agent-app",
    )
    identityProvider = { ...identityProvider, webuiClientId: "webui-spa" }
    const exempt = await (await settings.GET(event(request("GET")))).json()
    expect(exempt.data.enterpriseWebui).toBe("exempt")
    expect(exempt.data.exemptBrowserClients).toContainEqual({ issuer: "enterprise", clientId: "webui-spa" })
  })

  it("turning it off needs the owner's step-up", async () => {
    enforcing = true
    authResult = { ...authResult, session: { csrfToken: CSRF } }
    const headers = { "x-csrf-token": CSRF }
    isOwner = false
    expect((await settings.PATCH(event(request("PATCH", { requireEnrolledDeviceMode: "off" }, headers)))).status).toBe(
      403,
    )
    isOwner = true
    expect((await settings.PATCH(event(request("PATCH", { requireEnrolledDeviceMode: "off" }, headers)))).status).toBe(
      400,
    )
    passwordOk = false
    expect(
      (await settings.PATCH(event(request("PATCH", { requireEnrolledDeviceMode: "off", password: "wrong" }, headers))))
        .status,
    ).toBe(403)
    expect(calls.filter((call) => call.name === "settings")).toEqual([])
    passwordOk = true
    expect(
      (await settings.PATCH(event(request("PATCH", { requireEnrolledDeviceMode: "off", password: "right" }, headers))))
        .status,
    ).toBe(200)
  })
})
