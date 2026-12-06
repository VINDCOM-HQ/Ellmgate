import { afterEach, describe, expect, it } from "bun:test"
import { createGatewayClient, IDEMPOTENCY_KEY_HEADER } from "./gateway-client"

const originalFetch = globalThis.fetch
const KEY_PATTERN = /^[A-Za-z0-9_-]{16,128}$/
const SESSION_ID = "0192f1c2-7a4e-7b1d-9c3a-5e6f7a8b9c0d"
const SESSION = {
  id: SESSION_ID,
  title: "t",
  createdAt: "2026-11-17T01:30:00Z",
  updatedAt: "2026-11-17T01:30:00Z",
}

type Captured = { url: string; method: string; headers: Headers }

function stubGateway(status: number, response: unknown): Captured[] {
  const captured: Captured[] = []
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    captured.push({
      url: String(input),
      method: (init?.method ?? "GET").toUpperCase(),
      headers: new Headers(init?.headers),
    })
    if (status === 204) return new Response(null, { status })
    return new Response(JSON.stringify(response), { status, headers: { "content-type": "application/json" } })
  }) as typeof fetch
  return captured
}

function client() {
  return createGatewayClient({ baseUrl: "http://gateway.test/", enterprise: undefined })
}

afterEach(() => {
  globalThis.fetch = originalFetch
})

describe("Idempotency-Key on the WebUI's creating calls", () => {
  it("sends a fresh well-formed key on every session it creates", async () => {
    const captured = stubGateway(500, { error: { code: "internal", message: "x", status: 500 } })
    for (let attempt = 0; attempt < 2; attempt += 1) {
      await client()
        .createSession({ title: "t" })
        .catch(() => undefined)
    }
    const keys = captured.map((request) => request.headers.get(IDEMPOTENCY_KEY_HEADER) ?? "")
    expect(keys.every((key) => KEY_PATTERN.test(key))).toBe(true)
    expect(keys[0]).not.toBe(keys[1])
  })

  it("sends a key on folders, shares and summaries but never on reads or deletes", async () => {
    const captured = stubGateway(500, { error: { code: "internal", message: "x", status: 500 } })
    const gateway = client()
    await gateway.createFolder("f").catch(() => undefined)
    await gateway.createShare(SESSION_ID, { purpose: "colleague", grants: { users: [] } }).catch(() => undefined)
    await gateway.summarizeSession(SESSION_ID, { providerId: "p", modelId: "m" }).catch(() => undefined)
    await gateway.getShared("share-1").catch(() => undefined)
    await gateway.revokeShare(SESSION_ID).catch(() => undefined)
    const keyed = captured.map((request) => [request.method, request.headers.has(IDEMPOTENCY_KEY_HEADER)])
    expect(keyed).toEqual([
      ["POST", true],
      ["POST", true],
      ["POST", true],
      ["GET", false],
      ["DELETE", false],
    ])
  })
})

describe("native gateway paths", () => {
  it("names every command as a noun", async () => {
    const captured = stubGateway(200, { data: { title: "t" } })
    const gateway = client()
    expect(await gateway.resealSessionTitle(SESSION_ID, "t")).toEqual({ title: "t" })
    await gateway.revokeShare(SESSION_ID).catch(() => undefined)
    expect(captured.map((request) => `${request.method} ${new URL(request.url).pathname}`)).toEqual([
      `PUT /api/v1/sessions/${SESSION_ID}/sealed-title`,
      `DELETE /api/v1/sessions/${SESSION_ID}/shares`,
    ])
  })

  it("purges unavailable sealed content through the purges collection", async () => {
    const captured = stubGateway(200, { data: { purgedSessions: 0, purgedMessages: 0 } })
    await client()
      .purgeUnavailableSealedContent({ purgeAllUnavailable: true })
      .catch(() => undefined)
    expect(new URL(captured[0]?.url ?? "").pathname).toBe("/api/v1/sealed-content/purges")
  })

  it("summarises through the summaries collection", async () => {
    const captured = stubGateway(200, { data: SESSION })
    await client()
      .summarizeSession(SESSION_ID, { providerId: "p", modelId: "m" })
      .catch(() => undefined)
    expect(new URL(captured[0]?.url ?? "").pathname).toBe(`/api/v1/sessions/${SESSION_ID}/summaries`)
  })
})
