import { beforeEach, describe, expect, it, mock } from "bun:test"
import { createHash } from "node:crypto"
import { ApiError } from "#lib/server/api-utils.ts"

const TENANT_A = "11110000-0000-4000-8000-000000000001"
const TENANT_B = "22220000-0000-4000-8000-000000000002"
const FEED_PACK_A = new Uint8Array([69, 71, 67, 80, 1])
const FEED_SHA_A = "a".repeat(64)

let authenticated = true
let callerTenant = TENANT_A
let licensedTenants = new Set([TENANT_A, TENANT_B])
const feedPacks = new Map([[`${TENANT_A}:${FEED_SHA_A}`, FEED_PACK_A]])

const gate: { purposes: string[]; refusal: Response | null; suspended: boolean; headers: Record<string, string> } = {
  purposes: [],
  refusal: null,
  suspended: false,
  headers: {},
}

mock.module("#lib/server/enrollment/definitive-refusal.ts", () => ({
  requireAgentAuth: async () => {
    if (!authenticated) throw new ApiError(401, "Unauthorized")
    return { tenantId: callerTenant, userId: "u" }
  },
}))
mock.module("#lib/server/agent-caller.ts", () => ({
  findAgentCallerUser: async () => ({
    id: "user-1",
    email: "member@corp.example",
    displayName: "Member",
    suspendedAt: gate.suspended ? new Date() : null,
  }),
}))
mock.module("#lib/server/enrollment/request-gate.ts", () => ({
  enrollmentGate: async (_request: Request, purpose: string) => {
    gate.purposes.push(purpose)
    return gate.refusal
      ? { kind: "respond", response: gate.refusal }
      : { kind: "continue", activation: null, userKey: null, responseHeaders: gate.headers }
  },
}))
mock.module("#lib/server/web-threat-feeds/runtime.ts", () => ({
  tenantThreatFeedPackBytes: async (tenantId: string, sha256: string) =>
    licensedTenants.has(tenantId) ? (feedPacks.get(`${tenantId}:${sha256}`) ?? null) : null,
}))

const manifest = JSON.parse(
  await Bun.file(new URL("../../../../../../../../web-categories/pack/manifest.json", import.meta.url)).text(),
) as { sha256: string }

const { GET } = await import("./+server")

type GetEvent = Parameters<typeof GET>[0]

function get(sha256: string, headers: Record<string, string> = {}): Promise<Response> {
  const request = new Request(`http://admin.test/api/v1/device/web-category-packs/${sha256}`, { headers })
  return Promise.resolve(GET({ request, params: { sha256 } } as unknown as GetEvent))
}

beforeEach(() => {
  gate.purposes = []
  gate.refusal = null
  gate.suspended = false
  gate.headers = {}
  authenticated = true
  callerTenant = TENANT_A
  licensedTenants = new Set([TENANT_A, TENANT_B])
})

describe("GET /api/v1/device/web-category-packs/[sha256]", () => {
  it("refuses a request without agent authentication", async () => {
    authenticated = false
    const response = await get(manifest.sha256)
    expect(response.status).toBe(401)
    expect(response.headers.get("cache-control")).toBe("no-store")
  })

  it("asks the device gate with the packs proof purpose", async () => {
    expect((await get(manifest.sha256)).status).toBe(200)
    expect(gate.purposes).toEqual(["packs"])
  })

  it("returns the device gate refusal without serving the pack and keeps it uncached", async () => {
    gate.refusal = Response.json({ code: "enrolled_device_required" }, { status: 403 })
    const response = await get(manifest.sha256)
    expect(response.status).toBe(403)
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect((await response.json()).code).toBe("enrolled_device_required")
  })

  it("refuses a suspended account before the device gate", async () => {
    gate.suspended = true
    const response = await get(manifest.sha256)
    expect(response.status).toBe(403)
    expect(gate.purposes).toEqual([])
  })

  it("passes the device gate response headers through", async () => {
    gate.headers = { "x-ellmgate-device-cert": "cert" }
    const response = await get(manifest.sha256)
    expect(response.status).toBe(200)
    expect(response.headers.get("x-ellmgate-device-cert")).toBe("cert")
  })

  it("is a safe read with no state-changing handler, so it needs no CSRF token", async () => {
    const handlers = await import("./+server")
    expect(Object.keys(handlers).sort()).toEqual(["GET"])
  })

  it("serves the bundled pack by its content hash without letting any cache keep it", async () => {
    const response = await get(manifest.sha256)
    expect(response.status).toBe(200)
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect(response.headers.get("etag")).toBeNull()
    expect(response.headers.get("content-type")).toBe("application/octet-stream")
    const bytes = new Uint8Array(await response.arrayBuffer())
    expect(createHash("sha256").update(bytes).digest("hex")).toBe(manifest.sha256)
  })

  it("always sends the pack, since devices cache packs on disk by hash themselves", async () => {
    const response = await get(manifest.sha256, { "If-None-Match": `"${manifest.sha256}"` })
    expect(response.status).toBe(200)
    expect(response.headers.get("cache-control")).toBe("no-store")
  })

  it("serves the caller's own active threat feed pack", async () => {
    const response = await get(FEED_SHA_A)
    expect(response.status).toBe(200)
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(FEED_PACK_A)
  })

  it("never serves another tenant's threat feed pack", async () => {
    callerTenant = TENANT_B
    const response = await get(FEED_SHA_A)
    expect(response.status).toBe(404)
  })

  it("stops serving the threat feed pack when the licence no longer includes threat feeds", async () => {
    licensedTenants = new Set()
    expect((await get(FEED_SHA_A)).status).toBe(404)
    expect((await get(manifest.sha256)).status).toBe(200)
  })

  it("returns 404 for a hash it does not hold", async () => {
    const response = await get("e".repeat(64))
    expect(response.status).toBe(404)
    expect(response.headers.get("cache-control")).toBe("no-store")
  })

  it.each(["", "ABC", manifest.sha256.toUpperCase(), `${manifest.sha256}0`, "../../etc/passwd"])(
    "returns 404 for the malformed hash %p",
    async (bad) => {
      expect((await get(bad)).status).toBe(404)
    },
  )
})
