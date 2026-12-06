import { describe, expect, it } from "bun:test"
import { ApiError } from "@vindcom/platform-core/http/api-error"
import { assertPricePerTokenMcpUrl, PRICE_PER_TOKEN_MCP_URL } from "./price-per-token-connection"
import { extractMcpToolText } from "./mcp-jsonrpc-client"

function issueText(run: () => unknown): string {
  try {
    run()
  } catch (error) {
    if (error instanceof ApiError) {
      const details = JSON.stringify(error.details ?? {})
      return `${error.status} ${error.code ?? ""} ${details}`
    }
    throw error
  }
  return "did not throw"
}

describe("assertPricePerTokenMcpUrl", () => {
  it("accepts the canonical Price Per Token HTTPS URL", () => {
    expect(assertPricePerTokenMcpUrl("https://api.pricepertoken.com/mcp/mcp")).toBe(
      "https://api.pricepertoken.com/mcp/mcp",
    )
  })

  it("rejects non-HTTPS and non-allowlisted hosts", () => {
    expect(issueText(() => assertPricePerTokenMcpUrl("http://api.pricepertoken.com/mcp/mcp"))).toMatch(
      "Price Per Token MCP URL must use HTTPS",
    )
    expect(issueText(() => assertPricePerTokenMcpUrl("https://evil.example/mcp/mcp"))).toMatch(
      "Price Per Token MCP URL host is not allowed",
    )
    expect(issueText(() => assertPricePerTokenMcpUrl("https://api.pricepertoken.com/other"))).toMatch(
      "Price Per Token MCP URL path is not allowed",
    )
    expect(issueText(() => assertPricePerTokenMcpUrl("https://169.254.169.254/latest/meta-data"))).toMatch(
      "Price Per Token MCP URL host is not allowed",
    )
  })
})

describe("resolvePricePerTokenEndpoint", () => {
  it("exports the canonical fallback URL constant", () => {
    expect(PRICE_PER_TOKEN_MCP_URL).toBe("https://api.pricepertoken.com/mcp/mcp")
  })
})

describe("extractMcpToolText", () => {
  it("returns the first text content part", () => {
    expect(
      extractMcpToolText({
        content: [{ type: "text", text: '{"ok":true}' }],
        isError: false,
      }),
    ).toBe('{"ok":true}')
  })

  it("throws a generic error when the tool reports failure", () => {
    expect(() =>
      extractMcpToolText({
        content: [{ type: "text", text: "boom" }],
        isError: true,
      }),
    ).toThrow("MCP tool returned an error")
  })
})
