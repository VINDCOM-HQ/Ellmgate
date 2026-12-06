import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import { dedupeMcpNames, matchMcpNamesInPrompt, mcpMentionHint, resolveMcpNamesForSend } from "./composer-mcp-names"

function memoryStorage(store: Map<string, string>): Storage {
  return {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, value)
    },
    removeItem: (key: string) => {
      store.delete(key)
    },
    clear: () => store.clear(),
    key: () => null,
    get length() {
      return store.size
    },
  }
}

describe("dedupeMcpNames", () => {
  it("trims, drops blanks and dedupes case-insensitively", () => {
    expect(dedupeMcpNames([" n8n ", "N8N", "", "GitHub"])).toEqual(["n8n", "GitHub"])
  })
})

describe("matchMcpNamesInPrompt", () => {
  it("matches whole-word mentions only", () => {
    expect(matchMcpNamesInPrompt("ask github about it", ["GitHub", "git"])).toEqual(["GitHub"])
  })

  it("escapes regular expression characters in server names", () => {
    expect(matchMcpNamesInPrompt("use c.d please", ["c.d", "cxd"])).toEqual(["c.d"])
  })
})

describe("resolveMcpNamesForSend", () => {
  it("attaches a server the prompt mentions", () => {
    expect(resolveMcpNamesForSend("create a workflow in n8n", ["n8n"])).toEqual(["n8n"])
  })

  it("keeps the admin casing of mentioned servers", () => {
    expect(resolveMcpNamesForSend("use n8n and github", ["GitHub", "n8n"])).toEqual(["GitHub", "n8n"])
  })

  it("attaches nothing when the prompt mentions no server", () => {
    expect(resolveMcpNamesForSend("hello", ["n8n"])).toEqual([])
  })

  it("attaches nothing when no server is available to the user", () => {
    expect(resolveMcpNamesForSend("workflow in n8n", [])).toEqual([])
  })
})

describe("stored MCP selections from earlier builds", () => {
  const store = new Map<string, string>()
  const original = globalThis.localStorage

  beforeEach(() => {
    store.clear()
    store.set("ellmgate:webui:composer:mcp:user@example.com", JSON.stringify(["n8n", "GitHub"]))
    store.set("ellmgate:webui:composer:mcp:local", JSON.stringify(["n8n"]))
    globalThis.localStorage = memoryStorage(store)
  })

  afterEach(() => {
    globalThis.localStorage = original
  })

  it("do not attach servers the prompt does not mention", () => {
    expect(resolveMcpNamesForSend("hello", ["n8n", "GitHub"])).toEqual([])
  })

  it("do not attach servers the admin no longer makes available", () => {
    expect(resolveMcpNamesForSend("workflow in n8n", ["GitHub"])).toEqual([])
  })

  it("leave a mention-only send unchanged", () => {
    expect(resolveMcpNamesForSend("ask github", ["n8n", "GitHub"])).toEqual(["GitHub"])
  })
})

describe("mcpMentionHint", () => {
  it("lists the servers the user can mention", () => {
    expect(mcpMentionHint(["GitHub", "n8n"])).toBe(
      "Mention a server name in your message to use its tools: GitHub, n8n.",
    )
  })

  it("does not point at the add menu or use an em dash", () => {
    const hint = mcpMentionHint(["GitHub", "n8n"]) ?? ""
    expect(hint).not.toContain("+")
    expect(hint).not.toContain(String.fromCharCode(0x2014))
    expect(hint).not.toMatch(/select/i)
  })

  it("stays hidden with fewer than two distinct servers", () => {
    expect(mcpMentionHint([])).toBeNull()
    expect(mcpMentionHint(["GitHub"])).toBeNull()
    expect(mcpMentionHint(["GitHub", "github"])).toBeNull()
  })
})
