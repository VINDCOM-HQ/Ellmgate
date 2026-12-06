import { afterAll, beforeEach, describe, expect, it, mock } from "bun:test"
import { requiresCsrfCheck } from "#lib/server/request-path.ts"
import { CrossSiteRequestPolicy } from "#lib/server/cross-site-request-policy.ts"
import { usesHouseErrors } from "#lib/server/error-envelope-http.ts"

const state = {
  authMode: "local" as "local" | "oidc",
  revoked: null as { tid: string; sub: string } | null,
  revokeCalls: [] as Array<{ token: string; clientId: string }>,
  audits: [] as Array<{ event: string; details: Record<string, unknown> }>,
  failure: null as Error | null,
}

mock.module("#lib/server/auth-mode.ts", () => ({ resolveAuthMode: () => state.authMode }))
mock.module("#lib/server/oidc-authz.ts", () => ({
  revokeRefreshTokenForClient: async (token: string, clientId: string) => {
    state.revokeCalls.push({ token, clientId })
    if (state.failure) throw state.failure
    return state.revoked
  },
}))
mock.module("#lib/server/auth.ts", () => ({
  auditAuthEvent: async (event: string, details: Record<string, unknown>) => {
    state.audits.push({ event, details })
  },
}))

const { POST } = await import("./+server")

afterAll(() => {
  mock.restore()
})

const PATH = "/api/oidc/revoke"
const TOKEN = "refresh-token-value-0123456789"

function revoke(fields: Record<string, string>, contentType = "application/x-www-form-urlencoded"): Promise<Response> {
  const request = new Request(`https://console.test${PATH}`, {
    method: "POST",
    headers: { "Content-Type": contentType },
    body: new URLSearchParams(fields).toString(),
  })
  return POST({ request } as never) as Promise<Response>
}

describe("POST /api/oidc/revoke", () => {
  beforeEach(() => {
    state.authMode = "local"
    state.revoked = { tid: "tenant", sub: "user-uuid" }
    state.revokeCalls = []
    state.audits = []
    state.failure = null
  })

  it("revokes the presented refresh token for the presenting public client and audits it without the token", async () => {
    const res = await revoke({ token: TOKEN, client_id: "ellmgate-webui", token_type_hint: "refresh_token" })
    expect(res.status).toBe(200)
    expect(res.headers.get("cache-control")).toBe("no-store")
    expect(state.revokeCalls).toEqual([{ token: TOKEN, clientId: "ellmgate-webui" }])
    expect(state.audits).toEqual([
      {
        event: "logout",
        details: {
          tenantId: "tenant",
          userId: "user-uuid",
          subjectSpace: "console",
          path: PATH,
          reason: "local.token_revoked",
        },
      },
    ])
    expect(JSON.stringify(state.audits)).not.toContain(TOKEN)
  })

  it("answers 200 for an unknown, already revoked or foreign-client token, per RFC 7009", async () => {
    state.revoked = null
    const res = await revoke({ token: "unknown", client_id: "ellmgate-webui" })
    expect(res.status).toBe(200)
    expect(state.audits).toEqual([])
  })

  it("answers 200 for an access token hint it cannot revoke", async () => {
    state.revoked = null
    expect((await revoke({ token: "a.b.c", client_id: "ellmgate-webui", token_type_hint: "access_token" })).status).toBe(
      200,
    )
  })

  it("refuses an unknown client with invalid_client and revokes nothing", async () => {
    const res = await revoke({ token: TOKEN, client_id: "not-a-client" })
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: "invalid_client" })
    expect(state.revokeCalls).toEqual([])
  })

  it.each([
    ["no token", { client_id: "ellmgate-webui" }],
    ["an empty token", { token: "", client_id: "ellmgate-webui" }],
    ["an oversized token", { token: "x".repeat(5000), client_id: "ellmgate-webui" }],
  ])("refuses %s with invalid_request", async (_label, fields) => {
    const res = await revoke(fields)
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: "invalid_request" })
    expect(state.revokeCalls).toEqual([])
  })

  it("refuses a body that is not a form", async () => {
    const res = await revoke({ token: TOKEN, client_id: "ellmgate-webui" }, "application/json")
    expect(res.status).toBe(400)
    expect(state.revokeCalls).toEqual([])
  })

  it("is not served while an external identity provider is configured", async () => {
    state.authMode = "oidc"
    const res = await revoke({ token: TOKEN, client_id: "ellmgate-webui" })
    expect(res.status).toBe(404)
    expect(state.revokeCalls).toEqual([])
  })

  it("answers a generic server_error when storage fails, without detail", async () => {
    state.failure = new Error("redis down at 10.0.0.5")
    const res = await revoke({ token: TOKEN, client_id: "ellmgate-webui" })
    expect(res.status).toBe(500)
    expect(await res.json()).toEqual({ error: "server_error" })
  })

  it("is a cookie-free OAuth endpoint with RFC error bodies", () => {
    expect(CrossSiteRequestPolicy.isCookieFreeEndpoint(PATH)).toBe(true)
    expect(requiresCsrfCheck(PATH, "POST")).toBe(false)
    expect(usesHouseErrors(PATH)).toBe(false)
  })
})
