import { describe, expect, test } from "bun:test"
import { isUuidV7 } from "@ellmgate-ai/sdk/request-id"
import { fetchMcpInventory } from "./fetch-inventory"

function respond(body: unknown, status = 200) {
  return Promise.resolve(new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }))
}

const inventoryBody = {
  generation: 1,
  policyVersion: "mcp-grant-v1",
  governanceMode: "enforce",
  maxAgeSeconds: 300,
  ageMs: 12,
  stale: false,
  loaded: true,
  servers: [{ serverName: "github", status: "connected", toolCount: 1, gateRequirement: "none" }],
  tools: [{ wireName: "github__search", serverName: "github", severity: "read", gateRequirement: "none" }],
  serversPendingAuthorization: [],
}

describe("fetch mcp inventory", () => {
  test("names the desktop client and gives every request a fresh UUIDv7 request id", async () => {
    const headers: Headers[] = []
    const fetch = (_input: string, init?: RequestInit) => {
      headers.push(new Headers(init?.headers))
      return respond({ data: inventoryBody })
    }
    await fetchMcpInventory({ baseUrl: "http://127.0.0.1:4096", fetch })
    await fetchMcpInventory({ baseUrl: "http://127.0.0.1:4096", fetch })
    const [first, second] = headers
    expect(first?.get("x-ellmgate-client")).toMatch(/^desktop\/[A-Za-z0-9.+-]+; api=1; rev=1$/)
    expect(isUuidV7(first?.get("x-request-id") ?? "")).toBe(true)
    expect(second?.get("x-request-id")).not.toBe(first?.get("x-request-id"))
  })

  test("asks the engine for its governed inventory", async () => {
    const seen: string[] = []
    const fetch = (input: string) => {
      seen.push(input)
      return respond({ data: inventoryBody })
    }

    const inventory = await fetchMcpInventory({ baseUrl: "http://127.0.0.1:4096/", fetch })
    expect(seen).toEqual(["http://127.0.0.1:4096/api/v1/mcp-inventory"])
    expect(inventory.plane.kind).toBe("fresh")
    expect(inventory.servers[0]?.name).toBe("github")
    expect(inventory.tools[0]?.severity).toBe("read")
  })

  test("a refused response leaves the plane unreachable rather than empty-but-fine", async () => {
    const fetch = () => respond({ error: "nope" }, 404)
    const inventory = await fetchMcpInventory({ baseUrl: "http://127.0.0.1:4096", fetch })
    expect(inventory.plane.kind).toBe("unreachable")
    expect(inventory.servers).toEqual([])
  })

  test("a transport failure leaves the plane unreachable", async () => {
    const fetch = () => Promise.reject(new Error("connection refused"))
    expect((await fetchMcpInventory({ baseUrl: "http://127.0.0.1:4096", fetch })).plane.kind).toBe("unreachable")
  })

  test("a body that is not an inventory leaves the plane unreachable", async () => {
    const fetch = () => Promise.resolve(new Response("not json", { status: 200 }))
    expect((await fetchMcpInventory({ baseUrl: "http://127.0.0.1:4096", fetch })).plane.kind).toBe("unreachable")
  })

  test("no base url means nothing to ask", async () => {
    let called = false
    const fetch = () => {
      called = true
      return respond({ data: inventoryBody })
    }
    expect((await fetchMcpInventory({ baseUrl: "", fetch })).plane.kind).toBe("unreachable")
    expect(called).toBe(false)
  })

  test("a stale body is reported as stale, not as unreachable", async () => {
    const fetch = () => respond({ data: { ...inventoryBody, stale: true, ageMs: 400_000 } })
    const inventory = await fetchMcpInventory({ baseUrl: "http://127.0.0.1:4096", fetch })
    expect(inventory.plane).toEqual({ kind: "stale", ageMs: 400_000, maxAgeSeconds: 300 })
  })
})
