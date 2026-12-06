import { afterEach, describe, expect, it, spyOn } from "bun:test"
import { createGatewayClient } from "./gateway-client"

const originalFetch = globalThis.fetch

function client() {
  return createGatewayClient({ baseUrl: "http://gateway.test/", enterprise: undefined })
}

function respondWith(status: number): void {
  globalThis.fetch = (async () =>
    new Response(JSON.stringify({ error: { code: "forbidden", message: "no" } }), {
      status,
      headers: { "content-type": "application/json" },
    })) as typeof fetch
}

afterEach(() => {
  globalThis.fetch = originalFetch
})

describe("gateway client logging", () => {
  it("logs a refused request at warn with status and code but never the gateway URL", async () => {
    respondWith(403)
    const warn = spyOn(console, "warn").mockImplementation(() => undefined)
    const error = spyOn(console, "error").mockImplementation(() => undefined)
    try {
      await expect(client().json("/api/v1/example")).rejects.toThrow()
      expect(error).not.toHaveBeenCalled()
      const line = String(warn.mock.calls[0]?.[0] ?? "")
      expect(line).toContain("[warn] gateway request refused")
      expect(line).toContain('"status":403')
      expect(line).not.toContain("gateway.test")
    } finally {
      warn.mockRestore()
      error.mockRestore()
    }
  })

  it("logs a gateway server failure at error", async () => {
    respondWith(502)
    const error = spyOn(console, "error").mockImplementation(() => undefined)
    try {
      await expect(client().json("/api/v1/example")).rejects.toThrow()
      expect(String(error.mock.calls[0]?.[0] ?? "")).toContain("[error] gateway request refused")
    } finally {
      error.mockRestore()
    }
  })

  it("logs a network failure at warn by error name only", async () => {
    globalThis.fetch = (async () => {
      throw new TypeError("Failed to fetch http://gateway.test/api/v1/example")
    }) as typeof fetch
    const warn = spyOn(console, "warn").mockImplementation(() => undefined)
    try {
      await expect(client().json("/api/v1/example")).rejects.toThrow()
      const line = String(warn.mock.calls[0]?.[0] ?? "")
      expect(line).toContain('"errorName":"TypeError"')
      expect(line).not.toContain("gateway.test")
    } finally {
      warn.mockRestore()
    }
  })
})
