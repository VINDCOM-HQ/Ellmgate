import { describe, it, expect, mock, afterEach } from "bun:test"
import { CommunityToken } from "./community-token"

const TOKEN_ENDPOINT = "https://console.test/api/oidc/token"
const CLIENT_ID = "ellmgate-tui"

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } })
}

afterEach(() => {
  mock.restore()
})

describe("CommunityToken.refreshTokens", () => {
  it("posts a refresh_token grant and carries the refresh token forward when omitted", async () => {
    let captured: { init: RequestInit } | null = null
    globalThis.fetch = mock((_url: string, init: RequestInit) => {
      captured = { init }
      return Promise.resolve(jsonResponse({ access_token: "a2", expires_in: 3600, token_type: "Bearer" }))
    }) as unknown as typeof fetch

    const tokens = await CommunityToken.refreshTokens(TOKEN_ENDPOINT, CLIENT_ID, "old-refresh")
    const body = new URLSearchParams((captured as unknown as { init: RequestInit }).init.body as string)
    expect(body.get("grant_type")).toBe("refresh_token")
    expect(body.get("refresh_token")).toBe("old-refresh")
    expect(tokens.accessToken).toBe("a2")
    expect(tokens.refreshToken).toBe("old-refresh")
  })

  it("throws a typed rejection that keeps only the status and the parsed OAuth codes", async () => {
    globalThis.fetch = mock(() =>
      Promise.resolve(jsonResponse({ error: "invalid_grant", error_description: "line\r\nInjected: yes" }, 400)),
    ) as unknown as typeof fetch
    const error = await CommunityToken.refreshTokens(TOKEN_ENDPOINT, CLIENT_ID, "old").catch((caught) => caught)
    expect(error).toBeInstanceOf(CommunityToken.RefreshRejected)
    expect(error.message).toBe("Community token refresh failed: 400")
    expect(error.status).toBe(400)
    expect(error.error).toBe("invalid_grant")
    expect(error.reason).toBeNull()
    expect(Object.values(error).join(" ")).not.toContain("Injected")
    expect("rejectionDetail" in CommunityToken).toBe(false)
  })

  it("presents the rotating refresh token in a single attempt, even on 503", async () => {
    const fetchMock = mock(() =>
      Promise.resolve(new Response("busy", { status: 503, headers: { "Retry-After": "1" } })),
    )
    globalThis.fetch = fetchMock as unknown as typeof fetch
    const error = await CommunityToken.refreshTokens(TOKEN_ENDPOINT, CLIENT_ID, "old").catch((caught) => caught)
    expect(error).toBeInstanceOf(CommunityToken.RefreshRejected)
    expect(error.status).toBe(503)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it("defaults a missing expires_in and refuses a token type other than Bearer", async () => {
    globalThis.fetch = mock(() =>
      Promise.resolve(jsonResponse({ access_token: "a3", token_type: "bearer" })),
    ) as unknown as typeof fetch
    const before = Math.floor(Date.now() / 1000)
    const tokens = await CommunityToken.refreshTokens(TOKEN_ENDPOINT, CLIENT_ID, "old")
    expect(tokens.expiresAt).toBeGreaterThanOrEqual(before + CommunityToken.DEFAULT_EXPIRES_IN_SECONDS)
    globalThis.fetch = mock(() =>
      Promise.resolve(jsonResponse({ access_token: "a3", token_type: "DPoP" })),
    ) as unknown as typeof fetch
    await expect(CommunityToken.refreshTokens(TOKEN_ENDPOINT, CLIENT_ID, "old")).rejects.toThrow(
      "Community token refresh failed: 200",
    )
  })

  it("keeps an oversized refusal body out of the error", async () => {
    globalThis.fetch = mock(() =>
      Promise.resolve(jsonResponse({ error: "invalid_grant", error_description: "x".repeat(20_000) }, 400)),
    ) as unknown as typeof fetch
    const error = await CommunityToken.refreshTokens(TOKEN_ENDPOINT, CLIENT_ID, "old").catch((caught) => caught)
    expect(error.message).toBe("Community token refresh failed: 400")
    expect(error.status).toBe(400)
    expect(error.error).toBeNull()
    expect(error.reason).toBeNull()
  })
})

describe("CommunityToken.isExpired", () => {
  it("treats a token past its expiry buffer as expired", () => {
    const tokens = { accessToken: "a", refreshToken: "", expiresAt: Math.floor(Date.now() / 1000) + 10 }
    expect(CommunityToken.isExpired(tokens, 60)).toBe(true)
  })

  it("treats a fresh token as not expired", () => {
    const tokens = { accessToken: "a", refreshToken: "", expiresAt: Math.floor(Date.now() / 1000) + 3600 }
    expect(CommunityToken.isExpired(tokens, 60)).toBe(false)
  })
})

describe("CommunityToken.revokeRefreshToken", () => {
  const REVOCATION = "https://console.test/api/oidc/revoke"

  function recording(reply: () => Promise<Response>) {
    const calls: Array<{ url: string; init: RequestInit | undefined }> = []
    const fetchFn = (async (input: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(input), init })
      return reply()
    }) as typeof fetch
    return { calls, fetchFn }
  }

  it("posts the refresh token to the revocation endpoint as an RFC 7009 form, without cookies", async () => {
    const { calls, fetchFn } = recording(async () => new Response(null, { status: 200 }))
    const done = await CommunityToken.revokeRefreshToken({
      endpoint: REVOCATION,
      clientId: "ellmgate-webui",
      refreshToken: "refresh-to-revoke",
      fetchFn,
    })
    expect(done).toBe(true)
    expect(calls[0]?.url).toBe(REVOCATION)
    expect(calls[0]?.init?.method).toBe("POST")
    expect(calls[0]?.init?.credentials).toBe("omit")
    expect(calls[0]?.init?.redirect).toBe("error")
    const body = new URLSearchParams(String(calls[0]?.init?.body))
    expect(Object.fromEntries(body)).toEqual({
      token: "refresh-to-revoke",
      token_type_hint: "refresh_token",
      client_id: "ellmgate-webui",
    })
  })

  it("reports failure instead of throwing when the server refuses or cannot be reached", async () => {
    const refused = recording(async () => new Response('{"error":"invalid_client"}', { status: 400 }))
    const input = { endpoint: REVOCATION, clientId: "ellmgate-webui", refreshToken: "r" }
    expect(await CommunityToken.revokeRefreshToken({ ...input, fetchFn: refused.fetchFn })).toBe(false)
    const unreachable = recording(async () => {
      throw new TypeError("network down")
    })
    expect(await CommunityToken.revokeRefreshToken({ ...input, fetchFn: unreachable.fetchFn })).toBe(false)
  })

  it("sends nothing without a refresh token or an endpoint", async () => {
    const { calls, fetchFn } = recording(async () => new Response(null, { status: 200 }))
    expect(
      await CommunityToken.revokeRefreshToken({ endpoint: REVOCATION, clientId: "c", refreshToken: "", fetchFn }),
    ).toBe(false)
    expect(
      await CommunityToken.revokeRefreshToken({ endpoint: undefined, clientId: "c", refreshToken: "r", fetchFn }),
    ).toBe(false)
    expect(calls).toEqual([])
  })
})
