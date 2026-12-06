import { describe, expect, it } from "bun:test"
import { extractMcpSelections, stripMcpLines } from "./mcp-selection"

describe("extractMcpSelections", () => {
  const known = ["n8n", "GitHub"] as const

  it("extracts leading MCP lines in order", () => {
    const input = "MCP: n8n\nMCP: GitHub\nWhat workflows exist?"
    expect(extractMcpSelections(input, known)).toEqual({
      mcpNames: ["n8n", "GitHub"],
      text: "What workflows exist?",
    })
  })

  it("dedupes repeated MCP lines", () => {
    const input = "MCP: n8n\nMCP: n8n\nHello"
    expect(extractMcpSelections(input, known)).toEqual({
      mcpNames: ["n8n"],
      text: "Hello",
    })
  })

  it("preserves unknown MCP lines in text", () => {
    const input = "MCP: unknown\nHello"
    expect(extractMcpSelections(input, known)).toEqual({
      mcpNames: [],
      text: "MCP: unknown\nHello",
    })
  })

  it("matches names case-insensitively but returns canonical casing", () => {
    const input = "MCP: github\nHi"
    expect(extractMcpSelections(input, known)).toEqual({
      mcpNames: ["GitHub"],
      text: "Hi",
    })
  })
})

describe("stripMcpLines", () => {
  it("removes MCP lines from draft text", () => {
    expect(stripMcpLines("MCP: n8n\nhello")).toBe("hello")
    expect(stripMcpLines("MCP: GitHub\n\nworld")).toBe("world")
  })

  it("returns empty string when only MCP lines remain", () => {
    expect(stripMcpLines("MCP: n8n")).toBe("")
  })
})
