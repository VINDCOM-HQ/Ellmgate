import { describe, expect, it } from "bun:test"
import { ShadowAiCatalogue } from "./shadow-ai-catalogue"

const app = {
  id: "app.openai.chatgpt",
  name: "ChatGPT",
  vendor: "OpenAI",
  source: "installed_app",
  match: { windowsDisplayNames: ["ChatGPT"], macBundleIds: ["com.openai.chat"] },
  provenance: [{ field: "macBundleIds", url: "https://formulae.brew.sh/api/cask/chatgpt.json", checked: "2026-11-28" }],
}

const server = {
  id: "server.ollama.api",
  name: "Ollama API",
  vendor: "Ollama",
  source: "local_model_server",
  match: {
    ports: [11434],
    probePath: "/api/version",
    versionKey: "version",
    modelsPath: "/api/tags",
    modelsFormat: "ollamaTags",
  },
}

const store = {
  id: "model.ollama.models",
  name: "Ollama models",
  vendor: "Ollama",
  source: "model_file",
  match: {
    stores: [{ os: ["windows", "macos", "linux"], base: "home", path: [".ollama", "models"], layout: "ollama" }],
  },
}

const catalogue = { schemaVersion: 1, catalogueVersion: "2026.11.1", entries: [app, server, store] }

describe("ShadowAiCatalogue", () => {
  it("accepts a catalogue of typed signatures", () => {
    expect(ShadowAiCatalogue.Catalogue.safeParse(catalogue).success).toBe(true)
  })

  it("refuses an id whose prefix does not name the source", () => {
    const wrong = { ...app, id: "cli.openai.chatgpt" }
    expect(ShadowAiCatalogue.Catalogue.safeParse({ ...catalogue, entries: [wrong] }).success).toBe(false)
  })

  it("reserves the unclassified vendor for findings no entry matches", () => {
    const mcp = { id: "mcp.unclassified.server", name: "X", vendor: "X", source: "mcp_server", match: { npm: ["x"] } }
    expect(ShadowAiCatalogue.Entry.safeParse(mcp).success).toBe(false)
    expect(ShadowAiCatalogue.Entry.safeParse({ ...mcp, id: "custom.mcp.unclassified.server" }).success).toBe(false)
    expect(ShadowAiCatalogue.Entry.safeParse({ ...mcp, id: "mcp.unclassifiedish.server" }).success).toBe(true)
  })

  it("refuses duplicate ids", () => {
    expect(ShadowAiCatalogue.Catalogue.safeParse({ ...catalogue, entries: [app, app] }).success).toBe(false)
  })

  it("refuses a signature with nothing to match", () => {
    expect(ShadowAiCatalogue.Entry.safeParse({ ...app, match: {} }).success).toBe(false)
  })

  it("refuses unknown keys, so a pushed catalogue cannot add behaviour", () => {
    expect(ShadowAiCatalogue.Entry.safeParse({ ...app, match: { ...app.match, script: "rm" } }).success).toBe(false)
    expect(ShadowAiCatalogue.Entry.safeParse({ ...app, run: true }).success).toBe(false)
  })

  it("probes only unprivileged ports and plain paths", () => {
    expect(ShadowAiCatalogue.Entry.safeParse({ ...server, match: { ...server.match, ports: [80] } }).success).toBe(
      false,
    )
    expect(
      ShadowAiCatalogue.Entry.safeParse({ ...server, match: { ...server.match, probePath: "http://evil/" } }).success,
    ).toBe(false)
  })

  it("refuses a store path that climbs out of its base folder", () => {
    const climbing = { ...store, match: { stores: [{ ...store.match.stores[0], path: ["..", "other"] }] } }
    expect(ShadowAiCatalogue.Entry.safeParse(climbing).success).toBe(false)
    const separated = { ...store, match: { stores: [{ ...store.match.stores[0], path: ["a/b"] }] } }
    expect(ShadowAiCatalogue.Entry.safeParse(separated).success).toBe(false)
  })

  it("needs a recorded source for every store or bundle identifier", () => {
    expect(ShadowAiCatalogue.Entry.safeParse({ ...app, provenance: [] }).success).toBe(false)
    const browser = {
      id: "browser.a.b",
      name: "A",
      vendor: "V",
      source: "browser_extension",
      match: { chromiumIds: ["a".repeat(32)] },
    }
    expect(ShadowAiCatalogue.Entry.safeParse(browser).success).toBe(false)
    const sourced = {
      ...browser,
      provenance: [{ field: "chromiumIds", url: "https://chromewebstore.google.com/detail/x", checked: "2026-11-28" }],
    }
    expect(ShadowAiCatalogue.Entry.safeParse(sourced).success).toBe(true)
  })

  it("refuses provenance for a field the entry does not match on", () => {
    const extra = { field: "linuxDesktopIds", url: "https://flathub.org/apps/x", checked: "2026-11-28" }
    expect(ShadowAiCatalogue.Entry.safeParse({ ...app, provenance: [...app.provenance, extra] }).success).toBe(false)
  })

  it("accepts only https provenance URLs and ISO dates", () => {
    const withSource = (url: string, checked: string) => ({
      ...app,
      provenance: [{ field: "macBundleIds", url, checked }],
    })
    expect(ShadowAiCatalogue.Entry.safeParse(withSource("https://a.example/x?y=1", "2026-11-28")).success).toBe(true)
    expect(ShadowAiCatalogue.Entry.safeParse(withSource("http://a.example/x", "2026-11-28")).success).toBe(false)
    expect(ShadowAiCatalogue.Entry.safeParse(withSource("https://A.example/x", "2026-11-28")).success).toBe(false)
    expect(ShadowAiCatalogue.Entry.safeParse(withSource("https://a.example/x y", "2026-11-28")).success).toBe(false)
    expect(ShadowAiCatalogue.Entry.safeParse(withSource("https://a.example/x", "28 November")).success).toBe(false)
  })

  it("accepts only calendar catalogue versions", () => {
    expect(ShadowAiCatalogue.Catalogue.safeParse({ ...catalogue, catalogueVersion: "latest" }).success).toBe(false)
  })
})

const agent = {
  id: "agent.anthropic.claude-code",
  name: "Claude Code",
  vendor: "Anthropic",
  source: "ai_agent",
  match: {
    commands: ["claude"],
    configDirs: [{ os: ["windows", "macos", "linux"], base: "home", path: [".claude"] }],
    adapter: "claude-code",
  },
  provenance: [{ field: "configDirs", url: "https://code.claude.com/docs/en/claude-directory", checked: "2026-12-07" }],
  controls: [{ action: "govern", os: ["windows", "macos", "linux"] }],
  exports: { hostnames: ["api.anthropic.com"] },
}

const mcp = {
  id: "mcp.modelcontextprotocol.filesystem",
  name: "Filesystem MCP server",
  vendor: "Model Context Protocol",
  source: "mcp_server",
  match: { npm: ["@modelcontextprotocol/server-filesystem"] },
  controls: [{ action: "remove_config", os: ["windows", "macos", "linux"] }],
}

const plugin = {
  id: "plugin.example.release-notes",
  name: "Release notes skill",
  vendor: "Example",
  source: "agent_plugin",
  match: { agents: ["claude-code"], kinds: ["skill"], names: ["release-notes"] },
}

const key = {
  id: "key.openai.api",
  name: "OpenAI API key",
  vendor: "OpenAI",
  source: "api_key",
  match: { secretKinds: ["openai_key", "openai_key_legacy"] },
}

const v2 = { schemaVersion: 2, catalogueVersion: "2026.12.1", entries: [app, server, store, agent, mcp, plugin, key] }

describe("ShadowAiCatalogue schema 2", () => {
  it("accepts agents, MCP servers, agent plugins and API keys with controls and exports", () => {
    const parsed = ShadowAiCatalogue.Catalogue.safeParse(v2)
    expect(parsed.error?.issues ?? []).toEqual([])
  })

  it("still accepts a schema 1 catalogue", () => {
    expect(ShadowAiCatalogue.Catalogue.safeParse(catalogue).success).toBe(true)
  })

  it("keeps schema 2 features out of a schema 1 catalogue", () => {
    expect(ShadowAiCatalogue.Catalogue.safeParse({ ...catalogue, entries: [app, agent] }).success).toBe(false)
    const controlled = { ...app, controls: [{ action: "terminate", os: ["windows"] }] }
    expect(ShadowAiCatalogue.Catalogue.safeParse({ ...catalogue, entries: [controlled] }).success).toBe(false)
  })

  it("accepts an admin's custom entry under the reserved prefix", () => {
    const custom = { ...mcp, id: "custom.mcp.acme.internal-tools", name: "Acme internal tools" }
    expect(ShadowAiCatalogue.Entry.safeParse(custom).success).toBe(true)
    expect(ShadowAiCatalogue.CustomEntry.safeParse(custom).success).toBe(true)
    expect(ShadowAiCatalogue.CustomEntry.safeParse(mcp).success).toBe(false)
    expect(ShadowAiCatalogue.isCustomId("custom.mcp.acme.internal-tools")).toBe(true)
    expect(ShadowAiCatalogue.isCustomId("mcp.acme.internal-tools")).toBe(false)
  })

  it("refuses a custom id whose prefix does not name the source", () => {
    expect(ShadowAiCatalogue.Entry.safeParse({ ...mcp, id: "custom.app.acme.tools" }).success).toBe(false)
  })

  it("allows only the controls that make sense for the source", () => {
    const governedApp = { ...app, controls: [{ action: "govern", os: ["windows"] }] }
    expect(ShadowAiCatalogue.Entry.safeParse(governedApp).success).toBe(false)
    const lanBlockedMcp = { ...mcp, controls: [{ action: "block_lan", os: ["linux"] }] }
    expect(ShadowAiCatalogue.Entry.safeParse(lanBlockedMcp).success).toBe(false)
    const lanBlockedServer = { ...server, controls: [{ action: "block_lan", os: ["windows", "linux"] }] }
    expect(ShadowAiCatalogue.Entry.safeParse(lanBlockedServer).success).toBe(true)
    const exportedKey = { ...key, controls: [{ action: "export_only", os: ["macos"] }] }
    expect(ShadowAiCatalogue.Entry.safeParse(exportedKey).success).toBe(true)
  })

  it("governs only an agent with a known adapter", () => {
    const unadapted = { ...agent, match: { ...agent.match, adapter: undefined } }
    expect(ShadowAiCatalogue.Entry.safeParse(unadapted).success).toBe(false)
    const unknownAdapter = { ...agent, match: { ...agent.match, adapter: "made-up" } }
    expect(ShadowAiCatalogue.Entry.safeParse(unknownAdapter).success).toBe(false)
  })

  it("needs a recorded source for agent config folders and MCP hosts", () => {
    expect(ShadowAiCatalogue.Entry.safeParse({ ...agent, provenance: [] }).success).toBe(false)
    const remote = { ...mcp, match: { urlHosts: ["api.githubcopilot.com"] } }
    expect(ShadowAiCatalogue.Entry.safeParse(remote).success).toBe(false)
    const sourced = {
      ...remote,
      provenance: [{ field: "urlHosts", url: "https://github.com/github/github-mcp-server", checked: "2026-12-07" }],
    }
    expect(ShadowAiCatalogue.Entry.safeParse(sourced).success).toBe(true)
  })

  it("refuses config folders that climb out of their base", () => {
    const climbing = {
      ...agent,
      match: { ...agent.match, configDirs: [{ os: ["linux"], base: "home", path: ["..", "etc"] }] },
    }
    expect(ShadowAiCatalogue.Entry.safeParse(climbing).success).toBe(false)
  })

  it("accepts only well-formed export identifiers", () => {
    const withExports = (exports: object) => ({ ...agent, exports })
    expect(ShadowAiCatalogue.Entry.safeParse(withExports({ hostnames: ["*.openai.com"] })).success).toBe(true)
    expect(ShadowAiCatalogue.Entry.safeParse(withExports({ hostnames: ["https://openai.com"] })).success).toBe(false)
    expect(ShadowAiCatalogue.Entry.safeParse(withExports({ macTeamIds: ["5KNVDF7A39"] })).success).toBe(true)
    expect(ShadowAiCatalogue.Entry.safeParse(withExports({ macTeamIds: ["short"] })).success).toBe(false)
    expect(ShadowAiCatalogue.Entry.safeParse(withExports({ windowsExeNames: ["ChatGPT.exe"] })).success).toBe(true)
    expect(ShadowAiCatalogue.Entry.safeParse(withExports({ windowsExeNames: ["..\evil.exe"] })).success).toBe(false)
    expect(ShadowAiCatalogue.Entry.safeParse(withExports({})).success).toBe(false)
  })

  it("refuses an API key entry that names no secret kind", () => {
    expect(ShadowAiCatalogue.Entry.safeParse({ ...key, match: { secretKinds: [] } }).success).toBe(false)
    expect(ShadowAiCatalogue.Entry.safeParse({ ...key, match: { secretKinds: ["Not A Kind"] } }).success).toBe(false)
  })

  it("accepts only AI provider secret kinds, so an entry cannot count other credentials", () => {
    expect(ShadowAiCatalogue.Entry.safeParse({ ...key, match: { secretKinds: ["github_pat"] } }).success).toBe(false)
    expect(ShadowAiCatalogue.Entry.safeParse({ ...key, match: { secretKinds: ["aws_access_key"] } }).success).toBe(false)
    expect(ShadowAiCatalogue.Entry.safeParse({ ...key, match: { secretKinds: ["groq_key"] } }).success).toBe(true)
  })

  it("refuses an agent plugin entry that names hooks", () => {
    const hooks = { ...plugin, match: { ...plugin.match, kinds: ["skill", "hook"] } }
    expect(ShadowAiCatalogue.Entry.safeParse(hooks).success).toBe(false)
  })
})
