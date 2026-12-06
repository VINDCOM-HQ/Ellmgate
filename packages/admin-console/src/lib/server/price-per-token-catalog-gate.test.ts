import { beforeEach, describe, expect, it, mock } from "bun:test"

const gate = { configured: false }

mock.module("#lib/server/price-per-token-connection.ts", () => ({
  getPricePerTokenAvailability: async () => ({
    available: false,
    configured: gate.configured,
    enabled: false,
  }),
  resolvePricePerTokenEndpoint: async () => {
    throw new Error("should not resolve endpoint when MCP unavailable")
  },
}))

mock.module("#lib/server/mcp-jsonrpc-client.ts", () => ({
  McpJsonRpcClient: class {
    callTool() {
      throw new Error("MCP client should not be constructed")
    }
  },
  extractMcpToolText: () => "",
}))

describe("listPricePerTokenModels availability gate", () => {
  beforeEach(() => {
    gate.configured = false
    mock.module("#lib/server/price-per-token-connection.ts", () => ({
      getPricePerTokenAvailability: async () => ({
        available: false,
        configured: gate.configured,
        enabled: false,
      }),
      resolvePricePerTokenEndpoint: async () => {
        throw new Error("should not resolve endpoint when MCP unavailable")
      },
    }))
  })

  it("throws when Price Per Token MCP is not configured", async () => {
    const { listPricePerTokenModels } = await import("./price-per-token-catalog")
    await expect(listPricePerTokenModels({ tenantId: "a0000000-0000-1000-8000-000000000001" })).rejects.toMatchObject({
      status: 503,
      code: "market_intelligence_not_configured",
      retryAfterSeconds: 300,
    })
  })

  it("throws market_intelligence_disabled when Price Per Token MCP is configured but not enabled", async () => {
    gate.configured = true
    const { listPricePerTokenModels } = await import("./price-per-token-catalog")
    await expect(listPricePerTokenModels({ tenantId: "a0000000-0000-1000-8000-000000000001" })).rejects.toMatchObject({
      status: 503,
      code: "market_intelligence_disabled",
    })
  })
})
