import { afterEach, describe, expect, it } from "bun:test"
import { createGatewayClient, GatewayRequestError } from "./gateway-client"

const originalFetch = globalThis.fetch
const SHARE_ID = "4f5b1c2e-8d3a-4b6c-9e7f-1a2b3c4d5e6f"
const EXPORT_ID = "7a8b9c0d-1e2f-4a3b-8c4d-5e6f7a8b9c0d"
const USER_ID = "0f1e2d3c-4b5a-4968-8776-655443322110"

type Captured = { url: string; method: string; body: string | null }

function stub(response: unknown, status = 200): Captured[] {
  const captured: Captured[] = []
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    captured.push({
      url: String(input),
      method: (init?.method ?? "GET").toUpperCase(),
      body: typeof init?.body === "string" ? init.body : null,
    })
    return new Response(JSON.stringify(status < 300 ? { data: response } : response), {
      status,
      headers: { "content-type": "application/json" },
    })
  }) as typeof fetch
  return captured
}

function client() {
  return createGatewayClient({ baseUrl: "http://gateway.test/" })
}

const sharedView = {
  title: "Plan",
  shared: true,
  provenance: {
    ownerDisplayName: "Ann Owner",
    purpose: "colleague",
    sharedAt: "2026-10-01T00:00:00Z",
    expiresAt: "2026-10-31T00:00:00Z",
    via: "grant",
  },
}

afterEach(() => {
  globalThis.fetch = originalFetch
})

describe("WebUI sharing goes through the Gateway with an explicit audience", () => {
  it("posts the audience, expiry and purpose and parses the share", async () => {
    const captured = stub(
      { shareId: SHARE_ID, exportId: EXPORT_ID, purpose: "colleague", expiresAt: "2026-10-15T00:00:00Z" },
      201,
    )
    const request = {
      grants: { users: [USER_ID], roles: [], departments: [] },
      ttlDays: 7,
      purpose: "colleague" as const,
    }
    const info = await client().createShare("sess-1", request)
    expect(captured[0]?.method).toBe("POST")
    expect(captured[0]?.url).toBe("http://gateway.test/api/v1/sessions/sess-1/shares")
    expect(JSON.parse(captured[0]?.body ?? "{}")).toEqual(request)
    expect(info.shareId).toBe(SHARE_ID)
  })

  it("rejects a malformed share response instead of building a bogus link", async () => {
    stub({ shareId: "not-a-uuid" }, 201)
    await expect(
      client().createShare("sess-1", {
        grants: { users: [USER_ID], roles: [], departments: [] },
        ttlDays: 7,
        purpose: "colleague",
      }),
    ).rejects.toThrow()
  })

  it("reads a shared chat with its provenance", async () => {
    const captured = stub(sharedView)
    const view = await client().getShared(SHARE_ID)
    expect(captured[0]?.url).toBe(`http://gateway.test/api/v1/shares/${SHARE_ID}`)
    expect(view.provenance.ownerDisplayName).toBe("Ann Owner")
  })

  it("pages a shared transcript newest first with an opaque cursor", async () => {
    const captured: string[] = []
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      captured.push(String(input))
      return new Response(
        JSON.stringify({
          data: [{ role: "user", content: "hi", createdAt: "2026-10-01T00:00:00Z" }],
          nextCursor: captured.length === 1 ? "b2xkZXI" : null,
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      )
    }) as typeof fetch
    const newest = await client().getSharedMessages(SHARE_ID, null)
    expect(newest.nextCursor).toBe("b2xkZXI")
    const older = await client().getSharedMessages(SHARE_ID, newest.nextCursor)
    expect(older.nextCursor).toBeNull()
    expect(captured).toEqual([
      `http://gateway.test/api/v1/shares/${SHARE_ID}/messages`,
      `http://gateway.test/api/v1/shares/${SHARE_ID}/messages?cursor=b2xkZXI`,
    ])
  })

  it("surfaces a not-allowed share as a 404 GatewayRequestError", async () => {
    stub({ error: "not found" }, 404)
    const failure = await client()
      .getShared(SHARE_ID)
      .catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(GatewayRequestError)
    expect((failure as GatewayRequestError).status).toBe(404)
  })

  it("queries the audience through the Gateway, never the console directly", async () => {
    const captured = stub({
      users: [{ id: USER_ID, displayName: "Bea", email: "bea@example.test" }],
      roles: [],
      departments: [],
      supportRoles: [],
      policy: {
        enabled: true,
        defaultTtlDays: 30,
        maxTtlDays: 90,
        allowedPurposes: ["colleague", "support"],
        audience: { users: true, roles: true, departments: true, includeSubDepartments: true },
        supportRoleIds: [],
      },
    })
    const audience = await client().getShareAudience("be a")
    expect(captured[0]?.url).toBe("http://gateway.test/api/v1/share-audience?query=be+a")
    expect(audience.users[0]?.displayName).toBe("Bea")
  })

  it("refuses a share reply outside the gateway contract as upstream_failed", async () => {
    stub({ share_id: SHARE_ID, export_id: EXPORT_ID, purpose: "colleague", expires_at: "2026-10-15T00:00:00Z" }, 201)
    const failure = await client()
      .createShare("sess-1", {
        grants: { users: [USER_ID], roles: [], departments: [] },
        ttlDays: 7,
        purpose: "colleague",
      })
      .catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(GatewayRequestError)
    expect((failure as GatewayRequestError).status).toBe(502)
    expect((failure as GatewayRequestError).code).toBe("upstream_failed")
  })
})
