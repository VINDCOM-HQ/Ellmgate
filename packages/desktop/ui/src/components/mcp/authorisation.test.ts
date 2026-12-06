import { describe, expect, test } from "bun:test"
import { dict as en } from "@/i18n/en"
import { parseMcpInventory } from "./inventory"
import {
  MCP_AUTHORISATION_CODES,
  MCP_AUTHORISATION_UNKNOWN_KEY,
  mcpAuthorisationMessageKey,
  mcpAuthorisationView,
  mcpLaunchExpiryLabel,
  openableLaunchUrl,
  parseMcpLaunchGrant,
  readMcpAuthorisationCode,
  retainedMcpAuthorisations,
  type McpAuthorisationOutcome,
} from "./authorisation"

const NOW = Date.parse("2026-09-07T10:00:00.000Z")
const LAUNCH = "https://gateway.example.com/mcp/oauth/launch?t=launch-token-value"

function grantBody(overrides: Record<string, unknown> = {}) {
  return {
    serverName: "jira",
    launchUrl: LAUNCH,
    expiresAt: "2026-09-07T10:10:00.000Z",
    ...overrides,
  }
}

describe("mcp authorisation refusal taxonomy", () => {
  test("the engine's thirteen codes are the ones this surface knows", () => {
    expect([...MCP_AUTHORISATION_CODES]).toEqual([
      "mcp_policy_stale",
      "mcp_server_unknown",
      "mcp_server_not_pending",
      "mcp_gateway_unreachable",
      "mcp_gateway_unauthenticated",
      "mcp_authorization_unconfigured",
      "mcp_authorization_denied",
      "mcp_authorization_rate_limited",
      "mcp_authorization_provider_unavailable",
      "mcp_authorization_unavailable",
      "mcp_authorization_rejected",
      "mcp_authorization_unusable",
      "mcp_authorization_expired",
    ])
  })

  test("every code carries its own key and its own English sentence", () => {
    const keys = MCP_AUTHORISATION_CODES.map((code) => mcpAuthorisationMessageKey(code))
    expect(new Set(keys).size).toBe(MCP_AUTHORISATION_CODES.length)

    const messages = keys.map((key) => en[key])
    for (const message of messages) {
      expect(typeof message).toBe("string")
      expect(message.length).toBeGreaterThan(0)
    }
    expect(new Set(messages).size).toBe(MCP_AUTHORISATION_CODES.length)
  })

  test("a refusal never reads as an instruction to open the admin console", () => {
    const messages = [
      ...MCP_AUTHORISATION_CODES.map((code) => en[mcpAuthorisationMessageKey(code)]),
      en[mcpAuthorisationMessageKey(undefined)],
      en["mcpPanel.authorise.title"],
      en["mcpPanel.authorise.description"],
    ]
    for (const message of messages) {
      expect(message.toLowerCase()).not.toContain("admin console")
      expect(message.toLowerCase()).not.toContain("mcp-servers")
    }
  })

  test("an unrecognised code still says something rather than nothing", () => {
    const key = mcpAuthorisationMessageKey(undefined)
    expect(typeof en[key]).toBe("string")
    expect(en[key].length).toBeGreaterThan(0)
  })

  test("each refusal names the next action rather than restating the failure", () => {
    expect(en[mcpAuthorisationMessageKey("mcp_authorization_unconfigured")].toLowerCase()).toContain("administrator")
    expect(en[mcpAuthorisationMessageKey("mcp_gateway_unauthenticated")].toLowerCase()).toContain("sign in")
    expect(en[mcpAuthorisationMessageKey("mcp_authorization_rate_limited")].toLowerCase()).toContain("wait")
    expect(en[mcpAuthorisationMessageKey("mcp_server_not_pending")].toLowerCase()).toContain("refresh")
  })
})

describe("reading a refusal code off the wire", () => {
  test("a known code is taken as given", () => {
    expect(readMcpAuthorisationCode("mcp_authorization_denied")).toBe("mcp_authorization_denied")
    expect(readMcpAuthorisationCode("  mcp_policy_stale  ")).toBe("mcp_policy_stale")
  })

  test("anything the surface does not know is left undefined rather than guessed at", () => {
    expect(readMcpAuthorisationCode(undefined)).toBeUndefined()
    expect(readMcpAuthorisationCode(null)).toBeUndefined()
    expect(readMcpAuthorisationCode("")).toBeUndefined()
    expect(readMcpAuthorisationCode("mcp_something_new")).toBeUndefined()
    expect(readMcpAuthorisationCode(42)).toBeUndefined()
  })
})

describe("the launch url guard", () => {
  test("an https launch is openable", () => {
    expect(openableLaunchUrl(LAUNCH)).toBe(LAUNCH)
    expect(openableLaunchUrl(`  ${LAUNCH}  `)).toBe(LAUNCH)
  })

  test("plaintext is openable only when it cannot leave this machine", () => {
    expect(openableLaunchUrl("http://127.0.0.1:8080/mcp/oauth/launch?t=x")).toBe(
      "http://127.0.0.1:8080/mcp/oauth/launch?t=x",
    )
    expect(openableLaunchUrl("http://localhost:8080/mcp/oauth/launch?t=x")).toBe(
      "http://localhost:8080/mcp/oauth/launch?t=x",
    )
    expect(openableLaunchUrl("http://[::1]:8080/mcp/oauth/launch?t=x")).toBe("http://[::1]:8080/mcp/oauth/launch?t=x")
    expect(openableLaunchUrl("http://gateway.example.com/mcp/oauth/launch?t=x")).toBeUndefined()
  })

  test("a scheme that is not http or https is refused", () => {
    expect(openableLaunchUrl("javascript:alert(1)")).toBeUndefined()
    expect(openableLaunchUrl("file:///etc/passwd")).toBeUndefined()
    expect(openableLaunchUrl("data:text/html,<script>alert(1)</script>")).toBeUndefined()
    expect(openableLaunchUrl("//gateway.example.com/launch")).toBeUndefined()
    expect(openableLaunchUrl("/mcp/oauth/launch")).toBeUndefined()
  })

  test("whitespace, control characters and an empty value are refused", () => {
    expect(openableLaunchUrl("")).toBeUndefined()
    expect(openableLaunchUrl("   ")).toBeUndefined()
    expect(openableLaunchUrl("https://gateway.example.com/a b")).toBeUndefined()
    expect(openableLaunchUrl(`https://gateway.example.com/a${String.fromCharCode(10)}b`)).toBeUndefined()
    expect(openableLaunchUrl(`https://gateway.example.com/a${String.fromCharCode(9)}b`)).toBeUndefined()
    expect(openableLaunchUrl(`https://gateway.example.com/${String.fromCharCode(0)}`)).toBeUndefined()
  })

  test("a launch url longer than the engine will ever issue is refused", () => {
    const long = `https://gateway.example.com/?t=${"a".repeat(2048)}`
    expect(long.length).toBeGreaterThan(2048)
    expect(openableLaunchUrl(long)).toBeUndefined()
  })
})

describe("parsing a launch grant", () => {
  test("a well formed grant is taken", () => {
    const parsed = parseMcpLaunchGrant(grantBody(), NOW)
    expect(parsed).toEqual({
      kind: "grant",
      grant: { serverName: "jira", launchUrl: LAUNCH, expiresAt: "2026-09-07T10:10:00.000Z" },
    })
  })

  test("a shape mismatch is made loud rather than silently empty", () => {
    expect(parseMcpLaunchGrant(undefined, NOW)).toEqual({ kind: "refused", code: "mcp_authorization_unusable" })
    expect(parseMcpLaunchGrant({}, NOW)).toEqual({ kind: "refused", code: "mcp_authorization_unusable" })
    expect(parseMcpLaunchGrant(grantBody({ launchUrl: "" }), NOW)).toEqual({
      kind: "refused",
      code: "mcp_authorization_unusable",
    })
    expect(parseMcpLaunchGrant(grantBody({ serverName: "  " }), NOW)).toEqual({
      kind: "refused",
      code: "mcp_authorization_unusable",
    })
    expect(parseMcpLaunchGrant(grantBody({ expiresAt: "soon" }), NOW)).toEqual({
      kind: "refused",
      code: "mcp_authorization_unusable",
    })
  })

  test("a launch url this surface will not open is refused, not handed on", () => {
    expect(parseMcpLaunchGrant(grantBody({ launchUrl: "javascript:alert(1)" }), NOW)).toEqual({
      kind: "refused",
      code: "mcp_authorization_unusable",
    })
    expect(parseMcpLaunchGrant(grantBody({ launchUrl: "http://gateway.example.com/launch" }), NOW)).toEqual({
      kind: "refused",
      code: "mcp_authorization_unusable",
    })
  })

  test("a grant that is already dead on arrival is refused as expired", () => {
    expect(parseMcpLaunchGrant(grantBody({ expiresAt: "2026-09-07T09:59:59.000Z" }), NOW)).toEqual({
      kind: "refused",
      code: "mcp_authorization_expired",
    })
    expect(parseMcpLaunchGrant(grantBody({ expiresAt: "2026-09-07T10:00:00.000Z" }), NOW)).toEqual({
      kind: "refused",
      code: "mcp_authorization_expired",
    })
  })
})

describe("the expiry a developer is shown", () => {
  test("a real instant renders as a readable time", () => {
    const label = mcpLaunchExpiryLabel("2026-09-07T10:10:00.000Z")
    expect(typeof label).toBe("string")
    expect(label).toMatch(/\d/)
  })

  test("two different instants do not render identically", () => {
    expect(mcpLaunchExpiryLabel("2026-09-07T10:10:00.000Z")).not.toBe(mcpLaunchExpiryLabel("2026-09-07T13:41:00.000Z"))
  })

  test("junk renders as nothing rather than as an invalid date", () => {
    expect(mcpLaunchExpiryLabel("soon")).toBeUndefined()
    expect(mcpLaunchExpiryLabel("")).toBeUndefined()
  })
})

describe("the authorisation view a row renders", () => {
  test("an untouched row offers the action and says nothing else", () => {
    const view = mcpAuthorisationView(undefined, false)
    expect(view).toEqual({ actionKey: "mcpPanel.authorise.action" })
  })

  test("a request in flight says so and does not offer a second one", () => {
    const view = mcpAuthorisationView(undefined, true)
    expect(view.status).toEqual({ kind: "working", messageKey: "mcpPanel.authorise.working" })
  })

  test("a launch tells the developer it is single use, when it dies, and how to get another", () => {
    const view = mcpAuthorisationView(
      { kind: "launched", serverName: "jira", expiresAt: "2026-09-07T10:10:00.000Z" },
      false,
    )
    expect(view.actionKey).toBe("mcpPanel.authorise.action.again")
    expect(view.status?.kind).toBe("launched")
    expect(view.status).toMatchObject({ messageKey: "mcpPanel.authorise.launched" })

    const copy = en["mcpPanel.authorise.launched"].toLowerCase()
    expect(copy).toContain("once")
    expect(copy).toContain("{{expiry}}")
    expect(en["mcpPanel.authorise.action.again"].length).toBeGreaterThan(0)
  })

  test("a refusal renders its own message and still offers another attempt", () => {
    const view = mcpAuthorisationView(
      {
        kind: "refused",
        serverName: "jira",
        code: "mcp_authorization_rate_limited",
        messageKey: mcpAuthorisationMessageKey("mcp_authorization_rate_limited"),
      },
      false,
    )
    expect(view.actionKey).toBe("mcpPanel.authorise.action.again")
    expect(view.status).toEqual({
      kind: "refused",
      messageKey: "mcpPanel.authorise.refusal.rateLimited",
    })
  })

  test("the launch view never carries the url it came from", () => {
    const view = mcpAuthorisationView(
      { kind: "launched", serverName: "jira", expiresAt: "2026-09-07T10:10:00.000Z" },
      false,
    )
    expect(JSON.stringify(view)).not.toContain("http")
  })
})

describe("what a row keeps between refreshes", () => {
  const outcomes: Record<string, McpAuthorisationOutcome> = {
    jira: { kind: "launched", serverName: "jira", expiresAt: "2026-09-07T10:10:00.000Z" },
    github: {
      kind: "refused",
      serverName: "github",
      code: "mcp_authorization_denied",
      messageKey: "mcpPanel.authorise.refusal.denied",
    },
  }

  const inventory = (statuses: Record<string, string>) =>
    parseMcpInventory({
      servers: Object.entries(statuses).map(([name, status]) => ({ serverName: name, status, toolCount: 0 })),
      tools: [],
      serversPendingAuthorization: Object.entries(statuses)
        .filter(([, status]) => status === "needs_authorization")
        .map(([name]) => ({ serverName: name })),
    })

  test("a server still awaiting authorisation keeps what it was told", () => {
    const retained = retainedMcpAuthorisations(
      outcomes,
      inventory({ jira: "needs_authorization", github: "needs_authorization" }),
    )
    expect(Object.keys(retained).sort()).toEqual(["github", "jira"])
  })

  test("a server that no longer needs authorisation drops its stale message", () => {
    const retained = retainedMcpAuthorisations(
      outcomes,
      inventory({ jira: "connected", github: "needs_authorization" }),
    )
    expect(Object.keys(retained)).toEqual(["github"])
  })

  test("a server the gateway stopped offering drops its stale message", () => {
    expect(retainedMcpAuthorisations(outcomes, inventory({}))).toEqual({})
  })

  test("nothing retained ever names a url", () => {
    const retained = retainedMcpAuthorisations(
      outcomes,
      inventory({ jira: "needs_authorization", github: "needs_authorization" }),
    )
    expect(JSON.stringify(retained)).not.toContain("http")
  })
})

describe("the copy before a developer clicks", () => {
  test("it says the link works once and that it expires", () => {
    const copy = `${en["mcpPanel.authorise.title"]} ${en["mcpPanel.authorise.description"]}`.toLowerCase()
    expect(copy).toContain("once")
    expect(copy).toContain("expire")
  })

  test("the needs-authorisation hint no longer sends anyone to a console", () => {
    expect(en["mcpPanel.hint.needs_auth"].toLowerCase()).not.toContain("console")
  })
})

describe("the shared refusal contract", () => {
  test("this surface names every refusal the engine can emit", async () => {
    const contractPath = new URL("../../../../../sdk/contract/mcp-authorization-codes.contract.json", import.meta.url)
    const contract = (await Bun.file(contractPath).json()) as { codes: Array<{ code: string }> }
    const published = contract.codes.map((entry) => entry.code).sort()
    const surfaced: readonly string[] = MCP_AUTHORISATION_CODES

    expect(published.length).toBeGreaterThan(0)
    expect([...surfaced].sort()).toEqual(published)

    for (const code of MCP_AUTHORISATION_CODES) {
      const key = mcpAuthorisationMessageKey(code)
      expect(key).not.toBe(MCP_AUTHORISATION_UNKNOWN_KEY)
      expect(en[key]).toBeString()
    }
  })
})
