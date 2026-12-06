import { afterAll, beforeEach, describe, expect, it, mock } from "bun:test"

const GRANT = "urn:ietf:params:oauth:grant-type:token-exchange"

const state = { mode: "sso" as "sso" | "local", handled: [] as FormData[] }

const actualAuthMode = await import("#lib/server/auth-mode.ts")
mock.module("#lib/server/auth-mode.ts", () => ({
  ...actualAuthMode,
  resolveAuthMode: () => state.mode,
  assertLocalAuthAllowed: () => undefined,
}))
mock.module("#lib/server/oidc-token-exchange.ts", () => ({
  TokenExchangeGrant: {
    GRANT_TYPE: GRANT,
    handle: async (form: FormData) => {
      state.handled.push(form)
      return Response.json({ access_token: "console.at.jwt" }, { headers: { "Cache-Control": "no-store" } })
    },
  },
}))

const { POST } = await import("./+server")

function post(fields: Record<string, string>, headers: Record<string, string> = {}): Promise<Response> {
  const request = new Request("https://console.example.com/api/oidc/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", ...headers },
    body: new URLSearchParams(fields).toString(),
  })
  return POST({ request } as never)
}

describe("POST /api/oidc/token, token exchange", () => {
  beforeEach(() => {
    state.mode = "sso"
    state.handled = []
  })

  it("hands an RFC 8693 request to the exchange grant while an identity provider signs users in", async () => {
    const res = await post({ grant_type: GRANT, client_id: "agent-app", subject_token: "t" })
    expect(res.status).toBe(200)
    expect(state.handled).toHaveLength(1)
    expect(state.handled[0]?.get("client_id")).toBe("agent-app")
  })

  it("is a public client endpoint: a session cookie or bearer is neither needed nor used", async () => {
    const res = await post(
      { grant_type: GRANT, client_id: "agent-app", subject_token: "t" },
      { cookie: "ellmgate_session=someone-else", authorization: "Bearer someone-elses-token" },
    )
    expect(res.status).toBe(200)
    expect(state.handled[0]?.get("subject_token")).toBe("t")
  })

  it("keeps every other grant closed while an identity provider signs users in", async () => {
    const res = await post({ grant_type: "authorization_code", client_id: "ellmgate-desktop", code: "c" })
    expect(res.status).toBe(404)
    expect(state.handled).toHaveLength(0)
  })

  it("answers invalid_request for a body that is not a form", async () => {
    const request = new Request("https://console.example.com/api/oidc/token", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ grant_type: GRANT }),
    })
    const res = await POST({ request } as never)
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: "invalid_request" })
  })
})

afterAll(() => {
  mock.restore()
})
