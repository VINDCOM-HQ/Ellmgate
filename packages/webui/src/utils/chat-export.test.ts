import { describe, expect, it } from "bun:test"
import type { GatewayMessage } from "@/api/gateway-client"
import { sessionToMarkdown, exportFilename } from "./chat-export"

function m(role: GatewayMessage["role"], content: string, model: string | null = null): GatewayMessage {
  return {
    id: "x",
    parentId: null,
    role,
    content,
    modelId: model,
    providerId: null,
    tokensPrompt: 0,
    tokensCompletion: 0,
    createdAt: "2026-01-01T00:00:00.000Z",
  }
}

describe("sessionToMarkdown", () => {
  it("renders a title heading and role headings", () => {
    const md = sessionToMarkdown("My Chat", [m("user", "hello"), m("assistant", "hi there", "claude-x")])
    expect(md).toContain("# My Chat")
    expect(md).toContain("## You")
    expect(md).toContain("hello")
    expect(md).toContain("## Assistant (claude-x)")
    expect(md).toContain("hi there")
  })

  it("falls back to a default title when blank", () => {
    expect(sessionToMarkdown("   ", [])).toContain("# Conversation")
  })

  it("labels system messages", () => {
    expect(sessionToMarkdown("t", [m("system", "be nice")])).toContain("## System")
  })
})

describe("exportFilename", () => {
  it("slugifies the title and appends a date + extension", () => {
    const name = exportFilename("Hello, World!", "md")
    expect(name).toMatch(/^hello-world-\d{4}-\d{2}-\d{2}\.md$/)
  })

  it("falls back to 'conversation' for an empty/symbol-only title", () => {
    expect(exportFilename("!!!", "md")).toMatch(/^conversation-\d{4}-\d{2}-\d{2}\.md$/)
  })

  it("truncates very long titles", () => {
    const slug = exportFilename("a".repeat(200), "md").split("-2")[0]
    expect(slug.length).toBeLessThanOrEqual(60)
  })
})
