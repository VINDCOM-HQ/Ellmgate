import { describe, expect, test } from "bun:test"
import { createFakeEngine } from "@ellmgate-ai/sdk/testing"
import { OFFLINE_AFTER_MISSES, checkServerHealth, settledHealth } from "./server-health"

const versionBody = (revision: number) => ({
  product: "ellmgate",
  version: "0.1.0",
  edition: "community",
  build: { channel: "dev" },
  api: { version: 1, revision },
  clientApi: { min: 1, max: 1 },
})

const answering = (status: number, body: unknown) =>
  (async () =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    })) as unknown as typeof globalThis.fetch

describe("checkServerHealth", () => {
  test("is healthy against the recorded engine and reports its version", async () => {
    const engine = createFakeEngine()
    const result = await checkServerHealth(engine.baseUrl, engine.fetch)
    expect(result.healthy).toBe(true)
    expect(typeof result.version).toBe("string")
    const [request] = engine.received()
    expect(request?.operationId).toBe("getSystemVersion")
    expect(request?.headers["x-ellmgate-client"]).toMatch(/^desktop\/[A-Za-z0-9.+-]+; api=1; rev=1$/)
  })

  test("asks for an Ellmgate update when the engine refuses the client or is too old", async () => {
    const refusal = {
      error: { code: "engine_update_required", message: "Update Ellmgate on this device", status: 409 },
    }
    expect(await checkServerHealth("http://localhost:4096", answering(409, refusal))).toEqual({
      healthy: false,
      refusal: "Update Ellmgate on this device",
    })
    expect(await checkServerHealth("http://localhost:4096", answering(200, { data: versionBody(0) }))).toEqual({
      healthy: false,
      refusal: "Update Ellmgate on this device",
    })
    expect((await checkServerHealth("http://localhost:4096", answering(404, {}))).refusal).toBe(
      "Update Ellmgate on this device",
    )
  })

  test("returns unhealthy when the request fails", async () => {
    const fetch = (async () => {
      throw new Error("network")
    }) as unknown as typeof globalThis.fetch
    expect(await checkServerHealth("http://localhost:4096", fetch)).toEqual({ healthy: false })
  })

  test("uses the provided abort signal", async () => {
    const seen: { signal?: AbortSignal } = {}
    const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      seen.signal = init?.signal ?? (input instanceof Request ? input.signal : undefined)
      return new Response(JSON.stringify({ data: versionBody(1) }), {
        status: 200,
        headers: { "content-type": "application/json" },
      })
    }) as unknown as typeof globalThis.fetch
    const abort = new AbortController()
    await checkServerHealth("http://localhost:4096", fetch, { signal: abort.signal })
    expect(seen.signal).toBe(abort.signal)
  })
})

describe("settledHealth", () => {
  test("reports healthy as soon as a check passes", () => {
    expect(settledHealth({ current: false, healthy: true, misses: 0 })).toEqual({ shown: true, misses: 0 })
    expect(settledHealth({ current: undefined, healthy: true, misses: 3 })).toEqual({ shown: true, misses: 0 })
  })

  test("keeps a healthy engine shown as healthy through a single missed check", () => {
    expect(settledHealth({ current: true, healthy: false, misses: 0 })).toEqual({ shown: true, misses: 1 })
  })

  test("shows offline once the misses reach the limit", () => {
    expect(settledHealth({ current: true, healthy: false, misses: OFFLINE_AFTER_MISSES - 1 })).toEqual({
      shown: false,
      misses: OFFLINE_AFTER_MISSES,
    })
  })

  test("shows offline straight away when the engine was never healthy", () => {
    expect(settledHealth({ current: undefined, healthy: false, misses: 0 })).toEqual({ shown: false, misses: 1 })
    expect(settledHealth({ current: false, healthy: false, misses: 4 })).toEqual({ shown: false, misses: 5 })
  })
})
