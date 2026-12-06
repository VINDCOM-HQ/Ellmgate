import { describe, it, expect } from "bun:test"
import { credentialUrl } from "@vindcom/platform-core/testing/credential-fixtures"
import {
  ENGINE_UNREACHABLE_CODE,
  LAUNCH_UNUSABLE_CODE,
  engineUnreachable,
  launchNotice,
  readLaunchGrant,
  readRefusal,
  refusalMessage,
  type McpAuthorisationOutcome,
  type McpLaunchGrant,
} from "./authorisation"

const NOW_MS = Date.parse("2026-09-07T09:00:00.000Z")
const EXPIRES_AT = Date.parse("2026-09-07T09:10:00.000Z")
const LAUNCH_TOKEN = "b0YIVc4nUeGtQlKZ2fWq9sXpAoRmT7yD1jHgNvEz3Lk"
const LAUNCH_URL = `https://gateway.example.com/mcp/oauth/launch/0a4b1c2d-3e4f-4a5b-8c9d-0e1f2a3b4c5d?lt=${LAUNCH_TOKEN}`

const ENGINE_CODES = [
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
] as const

function body(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { serverName: "jira", launchUrl: LAUNCH_URL, expiresAt: new Date(EXPIRES_AT).toISOString(), ...overrides }
}

function envelope(status: number, code: string, message: string): Record<string, unknown> {
  return { error: { code, message, status } }
}

function grantOf(outcome: McpAuthorisationOutcome): McpLaunchGrant {
  if (!outcome.ok) throw new Error(`expected a grant, got refusal ${outcome.refusal.code}`)
  return outcome.grant
}

function refusalCode(outcome: McpAuthorisationOutcome): string {
  if (outcome.ok) throw new Error("expected a refusal, got a grant")
  return outcome.refusal.code
}

describe("readLaunchGrant", () => {
  it("accepts the engine's launch response and keeps the url verbatim", () => {
    const grant = grantOf(readLaunchGrant(body(), "jira", NOW_MS))
    expect(grant.serverName).toBe("jira")
    expect(grant.launchUrl).toBe(LAUNCH_URL)
    expect(grant.expiresAtMs).toBe(EXPIRES_AT)
  })

  it("falls back to the requested server name when the engine echoes none", () => {
    expect(grantOf(readLaunchGrant(body({ serverName: "" }), "jira", NOW_MS)).serverName).toBe("jira")
  })

  it("refuses a launch url that is already expired rather than opening it", () => {
    const outcome = readLaunchGrant(body({ expiresAt: new Date(NOW_MS - 1_000).toISOString() }), "jira", NOW_MS)
    expect(refusalCode(outcome)).toBe(LAUNCH_UNUSABLE_CODE)
  })

  it("refuses a launch url that expires exactly now", () => {
    expect(refusalCode(readLaunchGrant(body({ expiresAt: new Date(NOW_MS).toISOString() }), "jira", NOW_MS))).toBe(
      LAUNCH_UNUSABLE_CODE,
    )
  })

  for (const [label, expiresAt] of [
    ["an unparseable expiry", "not-a-date"],
    ["a missing expiry", ""],
    ["an epoch millisecond expiry", EXPIRES_AT],
    ["a date without a time", "2026-09-07"],
    ["an expiry with an offset", "2026-09-07T19:10:00.000+10:00"],
  ] as const) {
    it(`refuses ${label}`, () => {
      expect(refusalCode(readLaunchGrant(body({ expiresAt }), "jira", NOW_MS))).toBe(LAUNCH_UNUSABLE_CODE)
    })
  }

  for (const [label, launchUrl] of [
    ["a relative url", "/mcp/oauth/launch/abc?lt=token"],
    ["a plaintext url on a public host", "http://gateway.example.com/mcp/oauth/launch/abc?lt=token"],
    ["a javascript url", "javascript:alert(1)"],
    ["a file url", "file:///etc/passwd"],
    ["a url carrying whitespace", "https://gateway.example.com/launch abc?lt=token"],
    ["a url carrying a newline", "https://gateway.example.com/launch\n?lt=token"],
    [
      "a url carrying embedded credentials",
      credentialUrl({
        scheme: "https",
        user: "user",
        password: "secret",
        host: "gateway.example.com",
        path: "/launch?lt=token",
      }),
    ],
    ["an empty url", ""],
    ["a non-string url", 42],
  ] as const) {
    it(`refuses ${label} rather than opening it`, () => {
      expect(refusalCode(readLaunchGrant(body({ launchUrl }), "jira", NOW_MS))).toBe(LAUNCH_UNUSABLE_CODE)
    })
  }

  it("refuses a launch url over the 2048 byte ceiling", () => {
    const oversized = `https://gateway.example.com/mcp/oauth/launch/abc?lt=${"a".repeat(2048)}`
    expect(refusalCode(readLaunchGrant(body({ launchUrl: oversized }), "jira", NOW_MS))).toBe(LAUNCH_UNUSABLE_CODE)
  })

  it("accepts a plaintext launch url on loopback, because a local gateway has no TLS", () => {
    const loopback = "http://127.0.0.1:8080/mcp/oauth/launch/abc?lt=token"
    expect(grantOf(readLaunchGrant(body({ launchUrl: loopback }), "jira", NOW_MS)).launchUrl).toBe(loopback)
  })

  it("refuses a response that is not an object", () => {
    expect(refusalCode(readLaunchGrant("ok", "jira", NOW_MS))).toBe(LAUNCH_UNUSABLE_CODE)
  })

  it("explains a refused launch without naming the console", () => {
    const outcome = readLaunchGrant(body({ launchUrl: "" }), "jira", NOW_MS)
    expect(outcome.ok).toBe(false)
    if (outcome.ok) return
    expect(outcome.refusal.message.length).toBeGreaterThan(0)
    expect(outcome.refusal.message.toLowerCase()).not.toContain("admin console")
  })
})

describe("readRefusal", () => {
  it("gives each engine refusal code its own message", () => {
    const messages = ENGINE_CODES.map((code) => {
      const outcome = readRefusal(409, envelope(409, code, "engine text"))
      if (outcome.ok) throw new Error("expected a refusal")
      expect(outcome.refusal.code).toBe(code)
      return outcome.refusal.message
    })
    for (const message of messages) expect(message.length).toBeGreaterThan(0)
    expect(new Set(messages).size).toBe(ENGINE_CODES.length)
  })

  it("never sends anyone to the admin console", () => {
    for (const code of ENGINE_CODES) {
      const outcome = readRefusal(409, envelope(409, code, "engine text"))
      if (outcome.ok) throw new Error("expected a refusal")
      expect(outcome.refusal.message.toLowerCase()).not.toContain("admin console page")
    }
  })

  it("says the gateway is the problem, not the provider, when the gateway cannot be reached", () => {
    const outcome = readRefusal(503, envelope(503, "mcp_gateway_unreachable", "x"))
    if (outcome.ok) throw new Error("expected a refusal")
    expect(outcome.refusal.message.toLowerCase()).toContain("gateway")
  })

  it("tells someone to wait when the authorisation budget is spent", () => {
    const outcome = readRefusal(429, envelope(429, "mcp_authorization_rate_limited", "x"))
    if (outcome.ok) throw new Error("expected a refusal")
    expect(outcome.refusal.message.toLowerCase()).toContain("wait")
  })

  it("ignores a body that is not the v1 error envelope", () => {
    const outcome = readRefusal(418, { error: "The engine says no.", code: "mcp_future_code" })
    if (outcome.ok) throw new Error("expected a refusal")
    expect(outcome.refusal.code).toBe("mcp_authorization_http_418")
  })

  it("falls back to the engine's own text for a code this build does not know", () => {
    const outcome = readRefusal(418, envelope(418, "mcp_future_code", "The engine says no."))
    if (outcome.ok) throw new Error("expected a refusal")
    expect(outcome.refusal.code).toBe("mcp_future_code")
    expect(outcome.refusal.message).toBe("The engine says no.")
  })

  it("strips control characters and caps engine text it does not recognise", () => {
    const outcome = readRefusal(418, envelope(418, "mcp_future_code", `line\nbreak\u0007${"x".repeat(400)}`))
    if (outcome.ok) throw new Error("expected a refusal")
    expect(outcome.refusal.message).not.toContain("\n")
    expect(outcome.refusal.message).not.toContain("\u0007")
    expect(outcome.refusal.message.length).toBeLessThanOrEqual(240)
  })

  it("names the status when the engine sends no code and no text", () => {
    const outcome = readRefusal(500, undefined)
    if (outcome.ok) throw new Error("expected a refusal")
    expect(outcome.refusal.code).toBe("mcp_authorization_http_500")
    expect(outcome.refusal.message).toContain("500")
  })
})

describe("engineUnreachable", () => {
  it("is its own refusal class and says local tools are unaffected", () => {
    const outcome = engineUnreachable()
    if (outcome.ok) throw new Error("expected a refusal")
    expect(outcome.refusal.code).toBe(ENGINE_UNREACHABLE_CODE)
    expect(outcome.refusal.message.toLowerCase()).toContain("unaffected")
  })
})

describe("refusalMessage", () => {
  it("is undefined for a code this build does not know", () => {
    expect(refusalMessage("mcp_future_code")).toBeUndefined()
  })

  it("never resolves a message from the object prototype", () => {
    for (const code of ["constructor", "toString", "__proto__", "hasOwnProperty"]) {
      expect(refusalMessage(code)).toBeUndefined()
    }
  })

  it("is defined for every engine code", () => {
    for (const code of ENGINE_CODES) expect(refusalMessage(code)).toBeDefined()
  })
})

describe("launchNotice", () => {
  const grant: McpLaunchGrant = {
    serverName: "jira",
    launchUrl: LAUNCH_URL,
    expiresAtMs: EXPIRES_AT,
  }

  it("says the link works once and when it expires", () => {
    const notice = launchNotice(grant, NOW_MS)
    expect(notice.toLowerCase()).toContain("once")
    expect(notice).toContain("10 minutes")
  })

  it("tells someone returning later to use Authorise again", () => {
    expect(launchNotice(grant, NOW_MS)).toContain("Authorise")
  })

  it("carries no part of the launch url", () => {
    expect(launchNotice(grant, NOW_MS)).not.toContain(LAUNCH_TOKEN)
    expect(launchNotice(grant, NOW_MS)).not.toContain("gateway.example.com")
  })

  it("uses a singular minute where that is what is left", () => {
    expect(launchNotice({ ...grant, expiresAtMs: NOW_MS + 60_000 }, NOW_MS)).toContain("1 minute")
  })

  it("says under a minute rather than zero minutes", () => {
    expect(launchNotice({ ...grant, expiresAtMs: NOW_MS + 20_000 }, NOW_MS).toLowerCase()).toContain("under a minute")
  })
})

describe("the shared refusal contract", () => {
  it("names every refusal the engine can emit", async () => {
    const contractPath = new URL(
      "../../../../packages/sdk/contract/mcp-authorization-codes.contract.json",
      import.meta.url,
    )
    const contract = (await Bun.file(contractPath).json()) as { codes: Array<{ code: string }> }
    const published = contract.codes.map((entry) => entry.code)

    expect(published.length).toBeGreaterThan(0)
    for (const code of published) {
      const message = refusalMessage(code)
      expect(message, `no extension wording for ${code}`).toBeString()
      expect(message).not.toBe("")
    }
  })
})
