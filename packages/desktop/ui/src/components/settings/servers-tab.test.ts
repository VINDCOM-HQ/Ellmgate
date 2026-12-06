import { describe, expect, test } from "bun:test"
import { createStore } from "solid-js/store"
import { dict as en } from "@/i18n/en"
import type { McpAuthorisationOutcome } from "../mcp/authorisation"
import { MCP_SERVER_STATES, parseMcpInventory } from "../mcp/inventory"
import { mcpServerRowViews, mcpStateHintKey, mcpStateLabelKey } from "../mcp/presentation"

const SURFACE_FILES = ["./servers-tab.tsx", "../mcp/server-card.tsx", "../mcp/credential-blocks.tsx"]

const source = (await Promise.all(SURFACE_FILES.map((path) => Bun.file(new URL(path, import.meta.url)).text()))).join(
  "\n",
)

const PALETTE = new RegExp(
  "-(?:slate|gray|grey|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-\\d{2,3}\\b",
)

describe("the mcp surface introduces no colour of its own", () => {
  test("no raw hex, rgb or hsl literal", () => {
    expect(source).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
    expect(source).not.toMatch(/\brgba?\s*\(/)
    expect(source).not.toMatch(/\bhsla?\s*\(/)
  })

  test("no tailwind palette colour, only semantic roles", () => {
    expect(source).not.toMatch(PALETTE)
  })
})

describe("the console fallback is gone", () => {
  test("the surface no longer names the admin console", () => {
    expect(source).not.toContain("adminConsoleMcpUrl")
    expect(source).not.toContain("adminConsoleUrl")
    expect(source).not.toContain("mcp-servers")
    expect(source).not.toContain("__ELLMGATE_ENTERPRISE__")
  })

  test("the console copy has been removed from the dictionary", () => {
    const keys = Object.keys(en)
    expect(keys).not.toContain("prefs.mcp.authorise.console")
    expect(keys).not.toContain("prefs.mcp.authorise.noConsole")
  })
})

describe("the surface opens the provider's consent screen through the platform seam", () => {
  test("it calls the real begin leg", () => {
    expect(source).toContain("startMcpAuthorisation")
  })

  test("it hands the url to the platform rather than opening a window itself", () => {
    expect(source).toContain("openLink")
    expect(source).not.toContain("window.open")
    expect(source).not.toContain("location.href")
    expect(source).not.toContain("<a href")
  })

  test("the url is never named, stored or logged by the surface", () => {
    expect(source).not.toContain("launchUrl")
    expect(source).not.toContain("console.log")
  })
})

describe("the surface refreshes on return rather than adding a third mechanism", () => {
  test("no timer is introduced", () => {
    expect(source).not.toContain("setInterval")
    expect(source).not.toContain("setTimeout")
  })

  test("authorising reuses the same post-action re-check the toggle uses", () => {
    const refreshCalls = source.match(/void refresh\(\)|await refresh\(\)/g) ?? []
    expect(refreshCalls.length).toBeGreaterThanOrEqual(3)
    expect(source).toContain("mcpPanel.action.refresh")
  })
})

describe("what the surface holds on to between attempts", () => {
  const launched: McpAuthorisationOutcome = {
    kind: "launched",
    serverName: "jira",
    expiresAt: "2026-09-07T10:10:00.000Z",
  }
  const denied: McpAuthorisationOutcome = {
    kind: "refused",
    serverName: "jira",
    code: "mcp_authorization_denied",
    messageKey: "mcpPanel.authorise.refusal.denied",
  }

  test("a second attempt replaces the first outcome rather than merging into it", () => {
    const [store, setStore] = createStore({ authorisation: {} as Record<string, McpAuthorisationOutcome> })

    setStore("authorisation", { ...store.authorisation, jira: launched })
    expect(store.authorisation.jira).toEqual(launched)

    setStore("authorisation", { ...store.authorisation, jira: denied })
    expect(store.authorisation.jira).toEqual(denied)
    expect(Object.keys(store.authorisation.jira ?? {})).not.toContain("expiresAt")
  })

  test("the surface writes outcomes as whole values, never by mutating one in place", () => {
    expect(source).toContain("...store.authorisation")
    expect(source).not.toMatch(/setStore\("authorisation",\s*\w+,/)
  })
})

describe("the six states still render as before", () => {
  test("every state keeps its own label and hint in the dictionary", () => {
    for (const state of MCP_SERVER_STATES) {
      expect(typeof en[mcpStateLabelKey(state)]).toBe("string")
      expect(typeof en[mcpStateHintKey(state)]).toBe("string")
    }
    expect(new Set(MCP_SERVER_STATES.map((state) => en[mcpStateLabelKey(state)])).size).toBe(MCP_SERVER_STATES.length)
  })

  test("the surface still renders rows from the shared view mapping", () => {
    expect(source).toContain("mcpServerRowViews")
    expect(source).toContain("row.labelKey")
    expect(source).toContain("row.hintKey")
    expect(source).toContain("row.icon")
    expect(source).toContain("mcpToneClass")
  })

  test("the row mapping is unchanged for every state the engine can report", () => {
    const rows = mcpServerRowViews(
      parseMcpInventory({
        servers: [
          { serverName: "alpha", status: "connected", toolCount: 1, gateRequirement: "none" },
          { serverName: "bravo", status: "needs_authorization", toolCount: 0 },
          { serverName: "charlie", status: "broken", toolCount: 0 },
          { serverName: "delta", status: "disabled", toolCount: 2, gateRequirement: "human_gate" },
        ],
        tools: [],
        serversPendingAuthorization: [],
      }),
    )
    expect(rows.map((row) => row.state)).toEqual(["ready", "needs_auth", "unavailable", "withheld"])
    expect(rows.find((row) => row.name === "bravo")?.needsAuthorisation).toBe(true)
    expect(rows.filter((row) => row.needsAuthorisation)).toHaveLength(1)
  })
})

describe("revoking is the only credential control on this surface", () => {
  test("there is no local connect or disconnect control", () => {
    expect(source).toContain("row.canRevoke")
    expect(source).toContain("revokeMcpCredential")
    expect(source).toContain("RevokeBlock")
    expect(source).not.toContain("mcpToggleAction")
    expect(source).not.toContain("mcp.disconnect")
    expect(source).not.toContain("mcp.connect")
    expect(source).not.toContain("async function toggle(")
  })

  test("revoking is confirmed before it fires", () => {
    const revoke = source.slice(source.indexOf("async function revoke("))
    expect(revoke).toContain("arming")
    expect(source).toContain("mcpPanel.revoke.confirm.action")
    expect(source).toContain("mcpPanel.revoke.confirm.cancel")
  })
})
