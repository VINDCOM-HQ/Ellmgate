import { describe, expect, it, mock } from "bun:test"
import { ApiError } from "#lib/server/api-utils.ts"

const SERVICE_TOKEN = "gateway-service-token-0123456789abcdef"

const FEED_SHA = "c".repeat(64)
const FEED_PACK = new Uint8Array([69, 71, 67, 80, 2])
const UNLICENSED_FEED_SHA = "d".repeat(64)
const LICENCE_ERROR_SHA = "e".repeat(64)

mock.module("#lib/server/web-threat-feeds/runtime.ts", () => ({
  deploymentThreatFeedPackBytes: async (sha256: string) => {
    if (sha256 === LICENCE_ERROR_SHA) throw new ApiError(503, "Web threat feed state is temporarily unavailable")
    return sha256 === FEED_SHA ? FEED_PACK : null
  },
}))

mock.module("#runtime-env", () => ({
  env: () => ({ GATEWAY_TO_CONSOLE_TOKEN: SERVICE_TOKEN }),
}))

const manifest = JSON.parse(
  await Bun.file(new URL("../../../../../../../../web-categories/pack/manifest.json", import.meta.url)).text(),
) as { sha256: string }

const { GET } = await import("./+server")

type GetEvent = Parameters<typeof GET>[0]

function get(sha256: string, authorization?: string): Promise<Response> {
  const headers = authorization ? { authorization } : undefined
  const request = new Request(`http://admin.test/internal/v1/gateway/web-category-packs/${sha256}`, { headers })
  return Promise.resolve(GET({ request, params: { sha256 } } as unknown as GetEvent))
}

describe("GET /internal/v1/gateway/web-category-packs/[sha256]", () => {
  it("refuses a request without the gateway service token", async () => {
    expect((await get(manifest.sha256)).status).toBe(401)
    expect((await get(manifest.sha256, "Bearer wrong-token")).status).toBe(401)
  })

  it("serves the bundled pack with no-store caching", async () => {
    const response = await get(manifest.sha256, `Bearer ${SERVICE_TOKEN}`)
    expect(response.status).toBe(200)
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect(response.headers.get("etag")).toBeNull()
  })

  it("serves an active threat feed pack to the gateway by hash", async () => {
    const response = await get(FEED_SHA, `Bearer ${SERVICE_TOKEN}`)
    expect(response.status).toBe(200)
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(FEED_PACK)
    expect((await get(FEED_SHA)).status).toBe(401)
  })

  it("returns 404 for a threat feed pack the unlicensed deployment tenant no longer serves", async () => {
    expect((await get(UNLICENSED_FEED_SHA, `Bearer ${SERVICE_TOKEN}`)).status).toBe(404)
  })

  it("fails closed with 503 and no-store when the licence cannot be read", async () => {
    const response = await get(LICENCE_ERROR_SHA, `Bearer ${SERVICE_TOKEN}`)
    expect(response.status).toBe(503)
    expect(response.headers.get("cache-control")).toBe("no-store")
  })

  it("returns 404 for an unknown or malformed hash", async () => {
    expect((await get("f".repeat(64), `Bearer ${SERVICE_TOKEN}`)).status).toBe(404)
    expect((await get("nope", `Bearer ${SERVICE_TOKEN}`)).status).toBe(404)
  })
})
