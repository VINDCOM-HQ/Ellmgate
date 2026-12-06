import { describe, expect, it, mock, beforeEach, afterAll, beforeAll } from "bun:test"
import { credentialUrl } from "@vindcom/platform-core/testing/credential-fixtures"
import { startMockMcpServer, type MockMcpServer } from "../../../e2e/helpers/mcp-mock-server"

class BlockedOutboundTargetError extends Error {}

interface PinnedCall {
  readonly url: string
  readonly headers: Record<string, string>
  readonly body: string
}

const pinnedCalls: PinnedCall[] = []
let responder: (url: string, init?: RequestInit) => Promise<Response> = async () => new Response("{}", { status: 200 })

mock.module("@vindcom/platform-core/security/url-validation", () => ({
  UrlValidation: {
    BlockedOutboundTargetError,
    safeFetchPinned: async (url: string, init?: RequestInit): Promise<Response> => {
      pinnedCalls.push({
        url,
        headers: Object.fromEntries(new Headers(init?.headers).entries()),
        body: typeof init?.body === "string" ? init.body : "",
      })
      return responder(url, init)
    },
  },
}))

interface LoggedEvent {
  readonly level: string
  readonly message: string
  readonly context: Record<string, unknown>
}

const loggedEvents: LoggedEvent[] = []

function record(level: string) {
  return (message: string, context?: Record<string, unknown>): void => {
    loggedEvents.push({ level, message, context: context ?? {} })
  }
}

mock.module("#lib/server/server-logger.ts", () => ({
  logger: {
    debug: record("debug"),
    info: record("info"),
    warn: record("warn"),
    error: record("error"),
  },
}))

const connectionTest = await import("./mcp-connection-test")
const { MCP_PROTOCOL_VERSION, mcpConnectionTestStatuses, testMcpServerConnection, testRemoteMcpConnection } =
  connectionTest

const PROBE_URL = "https://n8n.example.com/mcp-server/http"
const ADVERTISED_PROTECTED_RESOURCE_URL = "https://mcp.example.invalid/.well-known/oauth-protected-resource/mcp"

function transportError(properties: { name?: string; code?: string; message?: string }): Error {
  const error = new Error(properties.message ?? "transport failure")
  if (properties.name) error.name = properties.name
  if (properties.code) Object.assign(error, { code: properties.code })
  return error
}

function lastCall(): PinnedCall {
  const call = pinnedCalls[pinnedCalls.length - 1]
  if (!call) throw new Error("safeFetchPinned was not called")
  return call
}

describe("mcp-connection-test", () => {
  beforeEach(() => {
    pinnedCalls.length = 0
    responder = async () => new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: {} }), { status: 200 })
  })

  it("exposes a single MCP protocol version constant", () => {
    expect(MCP_PROTOCOL_VERSION).toBe("2025-11-25")
  })

  it("no longer exports a local/stdio command test", () => {
    expect("testLocalMcpCommand" in connectionTest).toBe(false)
  })

  it("reports missing URL for remote servers without any outbound call", async () => {
    const result = await testRemoteMcpConnection({ type: "remote", url: "", headers: {} })
    expect(result.success).toBe(false)
    expect(result.status).toBe("invalid_config")
    expect(pinnedCalls.length).toBe(0)
  })

  it("rejects http:// endpoints outright", async () => {
    const result = await testRemoteMcpConnection({
      type: "remote",
      url: "http://localhost:5678/mcp-server/http",
      headers: { Authorization: "Bearer secret-token" },
    })

    expect(result.success).toBe(false)
    expect(result.status).toBe("invalid_config")
    expect(result.message).toContain("HTTPS")
    expect(pinnedCalls.length).toBe(0)
  })

  it("rejects non-http schemes", async () => {
    for (const url of ["ftp://example.com/mcp", "file:///etc/passwd", "not a url"]) {
      const result = await testRemoteMcpConnection({ type: "remote", url, headers: {} })
      expect(result.status).toBe("invalid_config")
    }
    expect(pinnedCalls.length).toBe(0)
  })

  it("sends the same protocol version in the header and the initialize body", async () => {
    await testRemoteMcpConnection({
      type: "remote",
      url: "https://n8n.example.com/mcp-server/http",
      headers: {},
    })

    const call = lastCall()
    const body = JSON.parse(call.body) as { params: { protocolVersion: string } }
    expect(call.headers["mcp-protocol-version"]).toBe(MCP_PROTOCOL_VERSION)
    expect(body.params.protocolVersion).toBe(MCP_PROTOCOL_VERSION)
    expect(body.params.protocolVersion).toBe(call.headers["mcp-protocol-version"] ?? "")
  })

  it("routes every outbound probe through the pinned SSRF-guarded fetch", async () => {
    await testRemoteMcpConnection({
      type: "remote",
      url: "https://n8n.example.com/mcp-server/http",
      headers: { Authorization: "Bearer token" },
    })

    expect(pinnedCalls.length).toBe(1)
    expect(lastCall().url).toBe("https://n8n.example.com/mcp-server/http")
  })

  it("treats HTTP 200 initialize response as connected", async () => {
    const result = await testRemoteMcpConnection({
      type: "remote",
      url: "https://n8n.example.com/mcp-server/http",
      headers: { Authorization: "Bearer token" },
    })

    expect(result.success).toBe(true)
    expect(result.status).toBe("connected")
    expect(result.httpStatus).toBe(200)
  })

  it("treats HTTP 401 as auth required but reachable", async () => {
    responder = async () => new Response("Unauthorized", { status: 401 })

    const result = await testRemoteMcpConnection({
      type: "remote",
      url: "https://api.githubcopilot.com/mcp/",
      headers: { Authorization: "Bearer invalid" },
    })

    expect(result.success).toBe(false)
    expect(result.status).toBe("auth_required")
    expect(result.reachable).toBe(true)
    expect(result.httpStatus).toBe(401)
    expect(result.message).toContain("reachable")
    expect(result.message).toContain("rejected")
  })

  it("treats HTTP 500 as an error response", async () => {
    responder = async () => new Response("boom", { status: 500 })

    const result = await testRemoteMcpConnection({
      type: "remote",
      url: "https://n8n.example.com/mcp-server/http",
      headers: {},
    })

    expect(result.success).toBe(false)
    expect(result.status).toBe("error_response")
    expect(result.httpStatus).toBe(500)
  })

  it("wraps bare JWT tokens before testing remote connections", async () => {
    const jwt = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiJ0ZXN0In0.signature"

    const result = await testRemoteMcpConnection({
      type: "remote",
      url: "https://n8n.example.com/mcp-server/http",
      headers: { Authorization: jwt },
    })

    expect(lastCall().headers.authorization).toBe(`Bearer ${jwt}`)
    expect(result.success).toBe(true)
  })

  it("maps a blocked SSRF target to invalid_config and never reports it as reachable", async () => {
    responder = async () => {
      throw new BlockedOutboundTargetError("blocked_address")
    }

    const result = await testRemoteMcpConnection({
      type: "remote",
      url: "https://rebind.attacker.test/rpc",
      headers: { Authorization: "Bearer secret-token" },
    })

    expect(result.success).toBe(false)
    expect(result.status).toBe("invalid_config")
    expect(result.message).not.toContain("secret-token")
  })

  it("reports unreachable endpoints for unclassifiable transport failures", async () => {
    responder = async () => {
      throw new Error("network down")
    }

    const result = await testRemoteMcpConnection({
      type: "remote",
      url: "https://n8n.example.com/mcp-server/http",
      headers: {},
    })

    expect(result.success).toBe(false)
    expect(result.status).toBe("unreachable")
    expect(result.reachable).toBe(false)
  })

  it("routes remote and sse servers through the remote connection test", async () => {
    for (const type of ["remote", "sse"] as const) {
      const result = await testMcpServerConnection({
        type,
        url: "https://n8n.example.com/mcp-server/http",
        headers: {},
      })
      expect(result.success).toBe(true)
    }
    expect(pinnedCalls.length).toBe(2)
  })
})

describe("mcp-connection-test reachability, driven against the mock MCP server", () => {
  let mockServer: MockMcpServer

  beforeAll(async () => {
    mockServer = await startMockMcpServer([{ name: "search" }], {
      protectedResourceUrl: ADVERTISED_PROTECTED_RESOURCE_URL,
    })
  })

  afterAll(async () => {
    await mockServer.close()
  })

  beforeEach(() => {
    pinnedCalls.length = 0
    mockServer.setAuthorizationMode("open")
    mockServer.setAdvisoryChallenge(false)
    mockServer.setTransport("json")
    responder = async (_url, init) => fetch(mockServer.url, init as RequestInit)
  })

  it("reports a server that accepts initialize as reachable and authorised", async () => {
    const result = await testRemoteMcpConnection({ type: "remote", url: PROBE_URL, headers: {} })

    expect(result.status).toBe("connected")
    expect(result.success).toBe(true)
    expect(result.reachable).toBe(true)
    expect(result.httpStatus).toBe(200)
    expect(result.recommendedCredentialMode).toBeUndefined()
  })

  it("treats a 200 carrying an advisory WWW-Authenticate header as a successful connection", async () => {
    mockServer.setAdvisoryChallenge(true)

    const result = await testRemoteMcpConnection({ type: "remote", url: PROBE_URL, headers: {} })

    expect(result.status).toBe("connected")
    expect(result.success).toBe(true)
    expect(result.reachable).toBe(true)
    expect(result.httpStatus).toBe(200)
  })

  it("recommends per-user OAuth when a working server advertises optional OAuth alongside its 200", async () => {
    mockServer.setAdvisoryChallenge(true)

    const result = await testRemoteMcpConnection({ type: "remote", url: PROBE_URL, headers: {} })

    expect(result.success).toBe(true)
    expect(result.recommendedCredentialMode).toBe("per_user_oauth")
    expect(result.message).toContain("per-user OAuth")
    expect(result.message).toContain("optional")
  })

  it("reads an SSE-framed 200 with an advisory challenge as a successful connection", async () => {
    mockServer.setAdvisoryChallenge(true)
    mockServer.setTransport("sse")

    const result = await testRemoteMcpConnection({ type: "remote", url: PROBE_URL, headers: {} })

    expect(result.status).toBe("connected")
    expect(result.recommendedCredentialMode).toBe("per_user_oauth")
  })

  it("makes no OAuth recommendation for a 200 whose challenge names no protected-resource document", async () => {
    responder = async () =>
      new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: {} }), {
        status: 200,
        headers: { "content-type": "application/json", "www-authenticate": 'Bearer realm="mcp"' },
      })

    const result = await testRemoteMcpConnection({ type: "remote", url: PROBE_URL, headers: {} })

    expect(result.status).toBe("connected")
    expect(result.success).toBe(true)
    expect(result.recommendedCredentialMode).toBeUndefined()
    expect(result.message).not.toContain("per-user OAuth")
  })

  it("reports a 401 carrying a WWW-Authenticate challenge as reachable, not unreachable", async () => {
    mockServer.setAuthorizationMode("oauth_challenge")

    const result = await testRemoteMcpConnection({ type: "remote", url: PROBE_URL, headers: {} })

    expect(result.status).toBe("auth_required")
    expect(result.reachable).toBe(true)
    expect(result.httpStatus).toBe(401)
    expect(result.success).toBe(false)
    expect(result.message).toContain("reachable")
    expect(result.message).not.toContain("Could not reach")
  })

  it("recommends per-user OAuth when the challenge advertises protected-resource metadata", async () => {
    mockServer.setAuthorizationMode("oauth_challenge")

    const result = await testRemoteMcpConnection({ type: "remote", url: PROBE_URL, headers: {} })

    expect(result.recommendedCredentialMode).toBe("per_user_oauth")
    expect(result.message).toContain("per-user OAuth")
  })

  it("makes no OAuth recommendation for a bare challenge with no protected-resource document", async () => {
    mockServer.setAuthorizationMode("bare_challenge")

    const result = await testRemoteMcpConnection({ type: "remote", url: PROBE_URL, headers: {} })

    expect(result.status).toBe("auth_required")
    expect(result.reachable).toBe(true)
    expect(result.recommendedCredentialMode).toBeUndefined()
    expect(result.message).not.toContain("per-user OAuth")
  })

  it("still reports reachable for a 401 that carries no challenge at all", async () => {
    mockServer.setAuthorizationMode("silent_refusal")

    const result = await testRemoteMcpConnection({ type: "remote", url: PROBE_URL, headers: {} })

    expect(result.status).toBe("auth_required")
    expect(result.reachable).toBe(true)
    expect(result.recommendedCredentialMode).toBeUndefined()
    expect(result.message).toContain("no authentication challenge")
  })

  it("credits a credential sent under a header name other than Authorization", async () => {
    mockServer.setAuthorizationMode("bare_challenge")

    const result = await testRemoteMcpConnection({
      type: "remote",
      url: PROBE_URL,
      headers: { "X-Api-Key": "probe-only-secret" },
      credentialSupplied: true,
    })

    expect(result.status).toBe("auth_required")
    expect(result.message).toContain("credential sent with this probe was rejected")
    expect(result.message).not.toContain("No credential was sent")
  })

  it("says no credential was sent when the probe really carried none", async () => {
    mockServer.setAuthorizationMode("bare_challenge")

    const result = await testRemoteMcpConnection({ type: "remote", url: PROBE_URL, headers: {} })

    expect(result.message).toContain("No credential was sent")
  })

  it("never echoes the upstream refusal body, its challenge text or the sent credential", async () => {
    mockServer.setAuthorizationMode("oauth_challenge")

    const result = await testRemoteMcpConnection({
      type: "remote",
      url: PROBE_URL,
      headers: { Authorization: "Bearer probe-only-secret" },
    })

    const serialised = JSON.stringify(result)
    expect(serialised).not.toContain("probe-only-secret")
    expect(serialised).not.toContain("invalid_token")
    expect(serialised).not.toContain("authorisation is required for this resource")
    expect(serialised).not.toContain("resource_metadata")
    expect(serialised).not.toContain(mockServer.origin)
    expect(serialised).not.toContain(ADVERTISED_PROTECTED_RESOURCE_URL)
  })
})

describe("mcp-connection-test transport failure classification", () => {
  beforeEach(() => {
    pinnedCalls.length = 0
  })

  const cases = [
    {
      label: "DNS failure",
      error: () => transportError({ name: "DNSException", code: "ENOTFOUND", message: "getaddrinfo ENOTFOUND" }),
      status: "dns_failure",
      wording: "could not be resolved",
    },
    {
      label: "TLS failure",
      error: () => transportError({ code: "CERT_HAS_EXPIRED", message: "certificate has expired" }),
      status: "tls_failure",
      wording: "TLS handshake",
    },
    {
      label: "connection refused",
      error: () => transportError({ code: "ConnectionRefused", message: "Unable to connect." }),
      status: "connection_refused",
      wording: "refused the connection",
    },
    {
      label: "timeout",
      error: () => transportError({ name: "TimeoutError", message: "The operation timed out." }),
      status: "timeout",
      wording: "did not answer",
    },
  ] as const

  for (const testCase of cases) {
    it(`classifies ${testCase.label} as ${testCase.status} and reports it as not reachable`, async () => {
      responder = async () => {
        throw testCase.error()
      }

      const result = await testRemoteMcpConnection({ type: "remote", url: PROBE_URL, headers: {} })

      expect(result.status).toBe(testCase.status)
      expect(result.reachable).toBe(false)
      expect(result.success).toBe(false)
      expect(result.httpStatus).toBeUndefined()
      expect(result.message).toContain(testCase.wording)
    })
  }

  it("gives every transport failure its own wording", async () => {
    const messages = new Set<string>()
    for (const testCase of cases) {
      responder = async () => {
        throw testCase.error()
      }
      const result = await testRemoteMcpConnection({ type: "remote", url: PROBE_URL, headers: {} })
      messages.add(result.message)
    }
    expect(messages.size).toBe(cases.length)
  })

  it("never leaks the underlying transport error text", async () => {
    responder = async () => {
      throw transportError({ code: "ENOTFOUND", message: "getaddrinfo ENOTFOUND secret-internal-host.corp" })
    }

    const result = await testRemoteMcpConnection({ type: "remote", url: PROBE_URL, headers: {} })

    expect(JSON.stringify(result)).not.toContain("secret-internal-host.corp")
  })

  it("declares only statuses the tester can actually produce", () => {
    expect([...mcpConnectionTestStatuses]).toEqual([
      "connected",
      "auth_required",
      "error_response",
      "invalid_config",
      "dns_failure",
      "tls_failure",
      "connection_refused",
      "timeout",
      "unreachable",
    ])
  })
})

describe("mcp-connection-test cause-chain classification", () => {
  beforeEach(() => {
    pinnedCalls.length = 0
  })

  function wrapped(cause: unknown): Error {
    const error = new Error("fetch failed", { cause })
    error.name = "TypeError"
    return error
  }

  async function classify(error: unknown): Promise<string> {
    responder = async () => {
      throw error
    }
    const result = await testRemoteMcpConnection({ type: "remote", url: PROBE_URL, headers: {} })
    return result.status
  }

  it("reads a TLS code that Node puts on error.cause rather than the wrapper", async () => {
    expect(await classify(wrapped(transportError({ code: "ERR_TLS_CERT_ALTNAME_INVALID" })))).toBe("tls_failure")
  })

  it("reads a DNS error name that sits on error.cause", async () => {
    expect(await classify(wrapped(transportError({ name: "DNSException" })))).toBe("dns_failure")
  })

  it("reads a refused-connection code from error.cause", async () => {
    expect(await classify(wrapped(transportError({ code: "ECONNREFUSED" })))).toBe("connection_refused")
  })

  it("prefers a specific cause name over the generic wrapper name", async () => {
    expect(await classify(wrapped(transportError({ name: "TimeoutError" })))).toBe("timeout")
  })

  it("still classifies an unwrapped error by its own name", async () => {
    expect(await classify(transportError({ name: "TimeoutError" }))).toBe("timeout")
  })

  it("terminates on a cyclic cause chain instead of looping forever", async () => {
    const inner = transportError({ message: "inner" })
    const outer = wrapped(inner)
    Object.assign(inner, { cause: outer })

    expect(await classify(outer)).toBe("unreachable")
  })

  it("finds a code within the bounded cause depth", async () => {
    const deep = wrapped(wrapped(transportError({ code: "ERR_TLS_CERT_ALTNAME_INVALID" })))

    expect(await classify(deep)).toBe("tls_failure")
  })

  it("stops walking once the cause chain exceeds the bounded depth", async () => {
    let error: unknown = transportError({ code: "ERR_TLS_CERT_ALTNAME_INVALID" })
    for (let depth = 0; depth < 8; depth += 1) {
      error = wrapped(error)
    }

    expect(await classify(error)).toBe("unreachable")
  })

  it("ignores a non-string code such as a DOMException numeric code", async () => {
    const domLike = new Error("aborted")
    domLike.name = "AbortError"
    Object.assign(domLike, { code: 20 })

    expect(await classify(wrapped(domLike))).toBe("timeout")
  })
})

describe("mcp-connection-test transport diagnostics", () => {
  beforeEach(() => {
    pinnedCalls.length = 0
    loggedEvents.length = 0
  })

  const CREDENTIALLED_URL = credentialUrl({
    scheme: "https",
    user: "probe-user",
    password: "sup3r-secret",
    host: "mcp.example.com",
    port: 8443,
    path: "/mcp?token=query-secret",
  })

  it("records the classification, error name and resolved cause code", async () => {
    const cause = transportError({ name: "Error", code: "ERR_TLS_CERT_ALTNAME_INVALID" })
    const wrapper = new Error("fetch failed", { cause })
    wrapper.name = "TypeError"
    responder = async () => {
      throw wrapper
    }

    const result = await testRemoteMcpConnection({ type: "remote", url: PROBE_URL, headers: {} })

    expect(result.status).toBe("tls_failure")
    const diagnostic = loggedEvents.find((entry) => entry.context.status === "tls_failure")
    expect(diagnostic).toBeDefined()
    expect(diagnostic?.context.errorCode).toBe("ERR_TLS_CERT_ALTNAME_INVALID")
    expect(diagnostic?.context.errorName).toBe("TypeError")
    expect(diagnostic?.context.origin).toBe("https://n8n.example.com")
  })

  it("records a diagnostic for an unclassifiable failure too", async () => {
    responder = async () => {
      throw transportError({ message: "something odd" })
    }

    await testRemoteMcpConnection({ type: "remote", url: PROBE_URL, headers: {} })

    expect(loggedEvents.some((entry) => entry.context.status === "unreachable")).toBe(true)
  })

  it("never logs URL credentials, query strings, headers, the request body or the error text", async () => {
    responder = async () => {
      throw transportError({ code: "ECONNREFUSED", message: "connect ECONNREFUSED 10.1.2.3:8443" })
    }

    await testRemoteMcpConnection({
      type: "remote",
      url: CREDENTIALLED_URL,
      headers: { Authorization: "Bearer header-secret-value" },
    })

    const serialised = JSON.stringify(loggedEvents)
    expect(serialised).not.toContain("sup3r-secret")
    expect(serialised).not.toContain("probe-user")
    expect(serialised).not.toContain("query-secret")
    expect(serialised).not.toContain("header-secret-value")
    expect(serialised).not.toContain("Authorization")
    expect(serialised).not.toContain("initialize")
    expect(serialised).not.toContain("10.1.2.3")
    expect(serialised).toContain("https://mcp.example.com:8443")
  })

  it("logs nothing for a successful probe", async () => {
    responder = async () => new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: {} }), { status: 200 })

    await testRemoteMcpConnection({ type: "remote", url: PROBE_URL, headers: {} })

    expect(loggedEvents.length).toBe(0)
  })
})
