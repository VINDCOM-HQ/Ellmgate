import { readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it, mock } from "bun:test"
import {
  fetchMcpServers,
  parseMcpInventoryRows,
  loadMcpInventoryForComposer,
  McpInventoryError,
} from "./fetch-mcp-servers"
import { SessionExpiredError } from "@/utils/session-expiry"

const MODULE_SOURCE = readFileSync(join(import.meta.dir, "fetch-mcp-servers.ts"), "utf8")

function inventoryResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify({ data: body }), {
    status,
    headers: { "Content-Type": "application/json" },
  })
}

function inventory(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    generation: "g1",
    policyVersion: "p1",
    governanceMode: "enforce",
    servers: [],
    tools: [],
    serversPendingAuthorization: [],
    ...overrides,
  }
}

function server(serverName: string, toolCount: number): Record<string, unknown> {
  return { serverName, gateRequirement: "none", toolCount, generation: "g1" }
}

function pending(serverName: string): Record<string, unknown> {
  return { serverName, credentialMode: "per_user_oauth", reason: "user_authorization_required" }
}

describe("parseMcpInventoryRows", () => {
  it("reads ready servers from the per-user inventory", () => {
    const rows = parseMcpInventoryRows(inventory({ servers: [server("github", 3), server("atlassian", 1)] }))

    expect(rows).toEqual([
      { name: "atlassian", authorisation: "ready", toolCount: 1 },
      { name: "github", authorisation: "ready", toolCount: 3 },
    ])
  })

  it("reads servers awaiting this user's authorisation as needs_auth", () => {
    const rows = parseMcpInventoryRows(inventory({ serversPendingAuthorization: [pending("linear")] }))

    expect(rows).toEqual([{ name: "linear", authorisation: "needs_auth", toolCount: 0 }])
  })

  it("lets a pending entry win over a ready entry of the same name", () => {
    const rows = parseMcpInventoryRows(
      inventory({ servers: [server("notion", 9)], serversPendingAuthorization: [pending("notion")] }),
    )

    expect(rows).toEqual([{ name: "notion", authorisation: "needs_auth", toolCount: 9 }])
  })

  it("trims names, drops blank ones and sorts by name", () => {
    const rows = parseMcpInventoryRows(
      inventory({
        servers: [server("  zeta ", 1), server(" ", 1)],
        serversPendingAuthorization: [pending("  alpha  ")],
      }),
    )

    expect(rows?.map((row) => row.name)).toEqual(["alpha", "zeta"])
  })

  it("refuses a payload outside the gateway contract", () => {
    expect(parseMcpInventoryRows(null)).toBeNull()
    expect(parseMcpInventoryRows("servers")).toBeNull()
    expect(parseMcpInventoryRows({})).toBeNull()
    expect(parseMcpInventoryRows(inventory({ servers: [{ serverName: 42 }] }))).toBeNull()
    expect(parseMcpInventoryRows(inventory({ servers: [server("solo", 2.5)] }))).toBeNull()
    expect(parseMcpInventoryRows(inventory({ servers: [server("solo", -1)] }))).toBeNull()
    expect(parseMcpInventoryRows(inventory({ serversPendingAuthorization: "not-an-array" }))).toBeNull()
  })

  it("publishes no wire field beyond the three the list needs", () => {
    const [row] = parseMcpInventoryRows(inventory({ servers: [server("github", 3)] })) ?? []

    expect(Object.keys(row ?? {}).sort()).toEqual(["authorisation", "name", "toolCount"])
  })

  it("carries no retired local/stdio server type", () => {
    expect(MODULE_SOURCE).not.toContain('"local"')
    expect(MODULE_SOURCE).not.toContain("stdio")
  })
})

describe("fetchMcpServers", () => {
  it("reads the per-user inventory, not the tenant registry", async () => {
    const fetchImpl = mock((_url: string) =>
      Promise.resolve(
        inventoryResponse(
          inventory({ servers: [server("github", 2)], serversPendingAuthorization: [pending("linear")] }),
        ),
      ),
    )

    const rows = await fetchMcpServers("https://gateway.example.com/", fetchImpl as unknown as typeof fetch)

    expect(fetchImpl.mock.calls[0]?.[0]).toBe("https://gateway.example.com/api/v1/mcp-inventory")
    expect(rows).toEqual([
      { name: "github", authorisation: "ready", toolCount: 2 },
      { name: "linear", authorisation: "needs_auth", toolCount: 0 },
    ])
  })

  it("reports a reply outside the contract as unavailable", async () => {
    const fetchImpl = mock((_url: string) => Promise.resolve(inventoryResponse({ servers: "nope" })))

    const failure = await fetchMcpServers("https://gateway.example.com", fetchImpl as unknown as typeof fetch).catch(
      (error: unknown) => error,
    )

    expect((failure as Error).message).toBe("MCP servers could not be loaded.")
  })

  it("never renders the gateway's own error text", async () => {
    const fetchImpl = mock((_url: string) =>
      Promise.resolve(new Response(JSON.stringify({ error: "gateway said something internal" }), { status: 502 })),
    )

    const failure = await fetchMcpServers("https://gateway.example.com", fetchImpl as unknown as typeof fetch).catch(
      (error: unknown) => error,
    )

    expect(failure).toBeInstanceOf(Error)
    expect((failure as Error).message).not.toContain("gateway said something internal")
  })

  it("throws a typed session expiry carrying the gateway code", async () => {
    const fetchImpl = mock((_url: string) =>
      Promise.resolve(new Response("{}", { status: 401, headers: { "x-ellmgate-error-code": "token_expired" } })),
    )

    const failure = await fetchMcpServers("https://gateway.example.com", fetchImpl as unknown as typeof fetch).catch(
      (error: unknown) => error,
    )

    expect(failure).toBeInstanceOf(SessionExpiredError)
    expect((failure as SessionExpiredError).code).toBe("token_expired")
  })

  it("reads the code from the house envelope when the header is absent", async () => {
    const fetchImpl = mock((_url: string) =>
      Promise.resolve(
        new Response(JSON.stringify({ error: { code: "unauthorized", message: "Sign in", status: 401 } }), {
          status: 401,
        }),
      ),
    )

    const failure = await fetchMcpServers("https://gateway.example.com", fetchImpl as unknown as typeof fetch).catch(
      (error: unknown) => error,
    )

    expect(failure).toBeInstanceOf(SessionExpiredError)
  })

  it("keeps a governed 403 a soft inventory failure so chat can stay up", async () => {
    const fetchImpl = mock((_url: string) =>
      Promise.resolve(new Response("{}", { status: 403, headers: { "x-ellmgate-error-code": "forbidden" } })),
    )

    const failure = await fetchMcpServers("https://gateway.example.com", fetchImpl as unknown as typeof fetch).catch(
      (error: unknown) => error,
    )

    expect(failure).toBeInstanceOf(McpInventoryError)
    expect((failure as McpInventoryError).failure).toBe("unavailable")
    expect((failure as Error).message).toBe("MCP servers could not be loaded.")
  })

  it("does not treat a bare status with no code as a session expiry", async () => {
    const fetchImpl = mock((_url: string) => Promise.resolve(new Response("{}", { status: 401 })))

    const failure = await fetchMcpServers("https://gateway.example.com", fetchImpl as unknown as typeof fetch).catch(
      (error: unknown) => error,
    )

    expect(failure).toBeInstanceOf(McpInventoryError)
  })
})

describe("loadMcpInventoryForComposer", () => {
  it("keeps a 403 as an empty inventory error instead of throwing", async () => {
    const fetchImpl = mock((_url: string) => Promise.resolve(new Response("{}", { status: 403 })))

    const result = await loadMcpInventoryForComposer(
      "https://gateway.example.com",
      fetchImpl as unknown as typeof fetch,
    )

    expect(result).toEqual({ servers: [], error: "MCP servers could not be loaded." })
  })

  it("explains that MCP servers need an enrolled device when the gateway keeps them to engines", async () => {
    const fetchImpl = mock((_url: string) =>
      Promise.resolve(
        new Response("{}", { status: 403, headers: { "x-ellmgate-error-code": "enrolled_device_required" } }),
      ),
    )

    const result = await loadMcpInventoryForComposer(
      "https://gateway.example.com",
      fetchImpl as unknown as typeof fetch,
    )

    expect(result).toEqual({
      servers: [],
      error: "MCP servers are available in the desktop and terminal apps on an enrolled device.",
    })
  })

  it("rethrows a session expiry so the auth boundary still runs", async () => {
    const fetchImpl = mock((_url: string) =>
      Promise.resolve(new Response("{}", { status: 401, headers: { "x-ellmgate-error-code": "session_expired" } })),
    )

    const failure = await loadMcpInventoryForComposer(
      "https://gateway.example.com",
      fetchImpl as unknown as typeof fetch,
    ).catch((error: unknown) => error)

    expect(failure).toBeInstanceOf(SessionExpiredError)
  })
})
