import { describe, expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { MCP_SERVER_PRESETS } from "#lib/mcp-server-presets.ts"

const componentDir = dirname(fileURLToPath(import.meta.url))
const read = (path: string) => readFileSync(join(componentDir, path), "utf8")

const sources = {
  catalogue: read("McpCatalogueBrowser.svelte"),
  detail: read("McpServerDetail.svelte"),
  page: read("../../../routes/mcp-servers/+page.svelte"),
}

describe("MCP servers screens describe remote Streamable HTTP servers only", () => {
  it("offers no Local catalogue filter, because every preset is remote", () => {
    expect(MCP_SERVER_PRESETS.every((preset) => preset.typeLabel === "Remote")).toBe(true)
    expect(sources.catalogue).not.toContain('value="Local"')
    expect(sources.catalogue).not.toContain("catalogTypeFilter")
  })

  it("never suggests a legacy SSE endpoint", () => {
    for (const source of Object.values(sources)) expect(source).not.toContain("/sse")
    expect(sources.detail).toContain("https://mcp.example.com/mcp")
  })
})
