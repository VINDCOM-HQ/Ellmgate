import { describe, expect, test } from "bun:test"
import { dict as en } from "@/i18n/en"
import { openLinkWithShellOpener, openLinkWithWindowOpener, type LinkOpenOutcome } from "@/utils/open-link"
import {
  MCP_AUTHORISATION_CODES,
  mcpAuthorisationMessageKey,
  mcpAuthorisationView,
  type McpAuthorisationCode,
} from "./authorisation"
import { startMcpAuthorisation, type McpLaunchOpener } from "./start-authorisation"

const BASE = "http://127.0.0.1:4096"
const TOKEN = "launch-token-value"
const LAUNCH = `https://gateway.example.com/mcp/oauth/launch?t=${TOKEN}`
const NOW = Date.parse("2026-09-07T10:00:00.000Z")
const EXPIRES = "2026-09-07T10:10:00.000Z"

type Opened = { readonly urls: string[]; readonly open: McpLaunchOpener }

const OPENED: LinkOpenOutcome = { kind: "opened" }

function recorder(outcome: LinkOpenOutcome = OPENED): Opened {
  const urls: string[] = []
  return {
    urls,
    open: (url: string) => {
      urls.push(url)
      return outcome
    },
  }
}

function ok(body: unknown) {
  return Promise.resolve(new Response(JSON.stringify({ data: body }), { status: 201, headers: { "content-type": "application/json" } }))
}

function refusal(status: number, code: string, header = true) {
  return Promise.resolve(
    new Response(JSON.stringify({ error: { code, message: "engine authored text", status: 400 } }), {
      status,
      headers: header ? { "x-ellmgate-error-code": code } : {},
    }),
  )
}

const grant = { flowId: "flow-1", serverName: "jira", launchUrl: LAUNCH, expiresAt: EXPIRES }

describe("starting authorisation from a pending row", () => {
  test("a pending server yields a launch and opens it", async () => {
    const seen: Array<{ url: string; method?: string }> = []
    const opened = recorder()
    const fetch = (url: string, init?: RequestInit) => {
      seen.push({ url, method: init?.method })
      return ok(grant)
    }

    const outcome = await startMcpAuthorisation({
      baseUrl: `${BASE}/`,
      fetch,
      serverName: "jira",
      openLink: opened.open,
      nowMs: NOW,
    })

    expect(seen).toEqual([{ url: `${BASE}/api/v1/mcp-servers/jira/authorizations`, method: "POST" }])
    expect(opened.urls).toEqual([LAUNCH])
    expect(outcome).toEqual({ kind: "launched", serverName: "jira", expiresAt: EXPIRES })
  })

  test("a server name with awkward characters is escaped into the path", async () => {
    const seen: string[] = []
    const fetch = (url: string) => {
      seen.push(url)
      return ok({ ...grant, serverName: "team/jira" })
    }

    await startMcpAuthorisation({
      baseUrl: BASE,
      fetch,
      serverName: "team/jira",
      openLink: recorder().open,
      nowMs: NOW,
    })
    expect(seen).toEqual([`${BASE}/api/v1/mcp-servers/team%2Fjira/authorizations`])
  })

  test("the launch url is opened once and retained nowhere", async () => {
    const opened = recorder()
    const outcome = await startMcpAuthorisation({
      baseUrl: BASE,
      fetch: () => ok(grant),
      serverName: "jira",
      openLink: opened.open,
      nowMs: NOW,
    })

    expect(opened.urls).toHaveLength(1)
    const retained = JSON.stringify(outcome)
    expect(retained).not.toContain(TOKEN)
    expect(retained).not.toContain("launchUrl")
    expect(retained).not.toContain("http")
    expect(Object.keys(outcome)).toEqual(["kind", "serverName", "expiresAt"])
  })
})

describe("every refusal class reaches the developer as itself", () => {
  const table: ReadonlyArray<{ status: number; code: McpAuthorisationCode }> = [
    { status: 503, code: "mcp_policy_stale" },
    { status: 404, code: "mcp_server_unknown" },
    { status: 409, code: "mcp_server_not_pending" },
    { status: 503, code: "mcp_gateway_unreachable" },
    { status: 401, code: "mcp_gateway_unauthenticated" },
    { status: 404, code: "mcp_authorization_unconfigured" },
    { status: 403, code: "mcp_authorization_denied" },
    { status: 429, code: "mcp_authorization_rate_limited" },
    { status: 502, code: "mcp_authorization_provider_unavailable" },
    { status: 503, code: "mcp_authorization_unavailable" },
    { status: 502, code: "mcp_authorization_rejected" },
    { status: 502, code: "mcp_authorization_unusable" },
    { status: 502, code: "mcp_authorization_expired" },
  ]

  test("the table covers the whole engine taxonomy", () => {
    expect(table.map((entry) => entry.code)).toEqual([...MCP_AUTHORISATION_CODES])
  })

  for (const entry of table) {
    test(`${entry.code} renders its own message and opens nothing`, async () => {
      const opened = recorder()
      const outcome = await startMcpAuthorisation({
        baseUrl: BASE,
        fetch: () => refusal(entry.status, entry.code),
        serverName: "jira",
        openLink: opened.open,
        nowMs: NOW,
      })

      expect(opened.urls).toEqual([])
      expect(outcome).toEqual({
        kind: "refused",
        serverName: "jira",
        code: entry.code,
        messageKey: mcpAuthorisationMessageKey(entry.code),
      })
    })
  }

  test("no two refusals in the taxonomy read the same", () => {
    const messages = table.map((entry) => en[mcpAuthorisationMessageKey(entry.code)])
    expect(new Set(messages).size).toBe(table.length)
  })

  test("the body code is read when the header is missing", async () => {
    const outcome = await startMcpAuthorisation({
      baseUrl: BASE,
      fetch: () => refusal(403, "mcp_authorization_denied", false),
      serverName: "jira",
      openLink: recorder().open,
      nowMs: NOW,
    })
    expect(outcome).toMatchObject({ kind: "refused", code: "mcp_authorization_denied" })
  })

  test("a code neither side knows still says something actionable", async () => {
    const outcome = await startMcpAuthorisation({
      baseUrl: BASE,
      fetch: () => refusal(418, "mcp_something_new"),
      serverName: "jira",
      openLink: recorder().open,
      nowMs: NOW,
    })
    expect(outcome).toEqual({
      kind: "refused",
      serverName: "jira",
      code: undefined,
      messageKey: "mcpPanel.authorise.refusal.unknown",
    })
  })

  test("gateway text is never reflected back at the developer", async () => {
    const outcome = await startMcpAuthorisation({
      baseUrl: BASE,
      fetch: () =>
        Promise.resolve(
          new Response(
            JSON.stringify({
              error: { code: "mcp_authorization_denied", message: "<script>alert(1)</script>", status: 400 },
            }),
            {
              status: 403,
            },
          ),
        ),
      serverName: "jira",
      openLink: recorder().open,
      nowMs: NOW,
    })
    expect(JSON.stringify(outcome)).not.toContain("script")
  })
})

describe("the surface never opens something it cannot vouch for", () => {
  test("a malformed launch url is refused rather than opened", async () => {
    const opened = recorder()
    const outcome = await startMcpAuthorisation({
      baseUrl: BASE,
      fetch: () => ok({ ...grant, launchUrl: "javascript:alert(1)" }),
      serverName: "jira",
      openLink: opened.open,
      nowMs: NOW,
    })

    expect(opened.urls).toEqual([])
    expect(outcome).toMatchObject({ kind: "refused", code: "mcp_authorization_unusable" })
  })

  test("a plaintext launch to a remote host is refused rather than opened", async () => {
    const opened = recorder()
    const outcome = await startMcpAuthorisation({
      baseUrl: BASE,
      fetch: () => ok({ ...grant, launchUrl: "http://gateway.example.com/launch?t=x" }),
      serverName: "jira",
      openLink: opened.open,
      nowMs: NOW,
    })

    expect(opened.urls).toEqual([])
    expect(outcome).toMatchObject({ kind: "refused", code: "mcp_authorization_unusable" })
  })

  test("a launch that has already expired is refused rather than opened", async () => {
    const opened = recorder()
    const outcome = await startMcpAuthorisation({
      baseUrl: BASE,
      fetch: () => ok({ ...grant, expiresAt: "2026-09-07T09:00:00.000Z" }),
      serverName: "jira",
      openLink: opened.open,
      nowMs: NOW,
    })

    expect(opened.urls).toEqual([])
    expect(outcome).toMatchObject({ kind: "refused", code: "mcp_authorization_expired" })
  })

  test("a 200 that is not json at all is refused rather than opened", async () => {
    const opened = recorder()
    const outcome = await startMcpAuthorisation({
      baseUrl: BASE,
      fetch: () => Promise.resolve(new Response("not json", { status: 200 })),
      serverName: "jira",
      openLink: opened.open,
      nowMs: NOW,
    })

    expect(opened.urls).toEqual([])
    expect(outcome).toMatchObject({ kind: "refused", code: "mcp_authorization_unusable" })
  })
})

describe("the legs that never reach the engine", () => {
  test("a transport failure is the gateway leg, not a provider problem", async () => {
    const outcome = await startMcpAuthorisation({
      baseUrl: BASE,
      fetch: () => Promise.reject(new Error("connection refused")),
      serverName: "jira",
      openLink: recorder().open,
      nowMs: NOW,
    })
    expect(outcome).toMatchObject({ kind: "refused", code: "mcp_gateway_unreachable" })
  })

  test("no engine address means nothing is asked and nothing is opened", async () => {
    let called = false
    const opened = recorder()
    const outcome = await startMcpAuthorisation({
      baseUrl: "  ",
      fetch: () => {
        called = true
        return ok(grant)
      },
      serverName: "jira",
      openLink: opened.open,
      nowMs: NOW,
    })

    expect(called).toBe(false)
    expect(opened.urls).toEqual([])
    expect(outcome).toMatchObject({ kind: "refused", code: "mcp_gateway_unreachable" })
  })

  test("an unnamed server is refused before a transaction is minted", async () => {
    let called = false
    const outcome = await startMcpAuthorisation({
      baseUrl: BASE,
      fetch: () => {
        called = true
        return ok(grant)
      },
      serverName: "   ",
      openLink: recorder().open,
      nowMs: NOW,
    })

    expect(called).toBe(false)
    expect(outcome).toMatchObject({ kind: "refused", code: "mcp_server_unknown" })
  })

  test("a browser that refuses to open the link says so instead of claiming success", async () => {
    const outcome = await startMcpAuthorisation({
      baseUrl: BASE,
      fetch: () => ok(grant),
      serverName: "jira",
      openLink: () => {
        throw new Error(`blocked ${LAUNCH}`)
      },
      nowMs: NOW,
    })

    expect(outcome).toEqual({
      kind: "refused",
      serverName: "jira",
      code: undefined,
      messageKey: "mcpPanel.authorise.refusal.unopened",
    })
    expect(JSON.stringify(outcome)).not.toContain(TOKEN)
  })
})

describe("a link that never opened is never reported as opened", () => {
  const blockedPopup: LinkOpenOutcome = { kind: "blocked", reason: "popup_blocked" }
  const openFailed: LinkOpenOutcome = { kind: "blocked", reason: "open_failed" }

  test("the web build's blocked popup reaches the developer as its own refusal", async () => {
    const outcome = await startMcpAuthorisation({
      baseUrl: BASE,
      fetch: () => ok(grant),
      serverName: "jira",
      openLink: (url) => openLinkWithWindowOpener(() => null, url),
      nowMs: NOW,
    })

    expect(outcome).toEqual({
      kind: "refused",
      serverName: "jira",
      code: undefined,
      messageKey: "mcpPanel.authorise.refusal.popupBlocked",
    })
    expect(JSON.stringify(outcome)).not.toContain(TOKEN)
  })

  test("the desktop build's rejecting shell open reaches the developer as its own refusal", async () => {
    const outcome = await startMcpAuthorisation({
      baseUrl: BASE,
      fetch: () => ok(grant),
      serverName: "jira",
      openLink: (url) => openLinkWithShellOpener(() => Promise.reject(new Error("no handler")), url),
      nowMs: NOW,
    })

    expect(outcome).toEqual({
      kind: "refused",
      serverName: "jira",
      code: undefined,
      messageKey: "mcpPanel.authorise.refusal.unopened",
    })
  })

  test("an opener that rejects outright is a refusal rather than an escaped rejection", async () => {
    const outcome = await startMcpAuthorisation({
      baseUrl: BASE,
      fetch: () => ok(grant),
      serverName: "jira",
      openLink: () => Promise.reject(new Error("seam broke its contract")),
      nowMs: NOW,
    })

    expect(outcome).toMatchObject({ kind: "refused", messageKey: "mcpPanel.authorise.refusal.unopened" })
  })

  test("the two blocked shapes do not read the same", () => {
    expect(en["mcpPanel.authorise.refusal.popupBlocked"]).not.toBe(en["mcpPanel.authorise.refusal.unopened"])
    expect(en["mcpPanel.authorise.refusal.popupBlocked"].toLowerCase()).toContain("pop-up")
  })

  for (const blocked of [blockedPopup, openFailed]) {
    test(`a ${blocked.reason} open renders the refused state, never the launched one`, async () => {
      const outcome = await startMcpAuthorisation({
        baseUrl: BASE,
        fetch: () => ok(grant),
        serverName: "jira",
        openLink: recorder(blocked).open,
        nowMs: NOW,
      })

      const view = mcpAuthorisationView(outcome, false)
      expect(view.status?.kind).toBe("refused")
      expect(view.actionKey).toBe("mcpPanel.authorise.action.again")
      expect(view.status && "expiry" in view.status).toBe(false)
      expect(typeof en[view.status!.messageKey]).toBe("string")
    })
  }

  test("an open that does happen still renders the launched state", async () => {
    const outcome = await startMcpAuthorisation({
      baseUrl: BASE,
      fetch: () => ok(grant),
      serverName: "jira",
      openLink: (url) => openLinkWithWindowOpener(() => ({ closed: false, href: url }), url),
      nowMs: NOW,
    })

    const view = mcpAuthorisationView(outcome, false)
    expect(outcome).toEqual({ kind: "launched", serverName: "jira", expiresAt: EXPIRES })
    expect(view.status?.kind).toBe("launched")
  })
})
