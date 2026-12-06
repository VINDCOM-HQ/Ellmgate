import { beforeEach, describe, expect, mock, test } from "bun:test"
import { canonicalJsonDigest } from "@vindcom/platform-core/security/mcp-tool-hash"

const GATEWAY_URL = "https://gateway.example.internal"
const CONSOLE_TO_GATEWAY_TOKEN = "console-to-gateway-0123456789abcdef0123456789"
const MCP_URL = "https://mcp.atlassian.com/v1/sse"
const ISSUER = "https://mcp.atlassian.com"

let gatewayEnv: Record<string, string | undefined> = {}

mock.module("#runtime-env", () => ({
  env: () => ({ ...gatewayEnv }),
}))

const { discoverMcpAuthorization } = await import("./mcp-discovery-metadata")

interface Recorded {
  readonly url: string
  readonly method: string | undefined
  readonly authorization: string | null
  readonly client: string | null
  readonly requestId: string | null
  readonly body: unknown
}

let recorded: Recorded[] = []

const asDocument = {
  issuer: ISSUER,
  authorization_endpoint: `${ISSUER}/v1/authorize`,
  token_endpoint: `${ISSUER}/v1/token`,
  registration_endpoint: `${ISSUER}/v1/register`,
  code_challenge_methods_supported: ["S256"],
}

function gatewayAnswer(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    data: {
      protectedResource: {
        resource: MCP_URL,
        authorizationServers: [ISSUER],
        scopesSupported: ["read:jira-work"],
        metadataUrl: `${ISSUER}/.well-known/oauth-protected-resource/v1/sse`,
        pointerRejected: false,
        document: { resource: MCP_URL, authorization_servers: [ISSUER] },
      },
      authorizationServer: {
        issuer: ISSUER,
        authorizationEndpoint: `${ISSUER}/v1/authorize`,
        tokenEndpoint: `${ISSUER}/v1/token`,
        revocationEndpoint: null,
        registrationEndpoint: `${ISSUER}/v1/register`,
        serviceDocumentation: "https://docs.github.com/en/apps/oauth-apps",
        jwksUri: null,
        scopesSupported: ["read:jira-work"],
        codeChallengeMethodsSupported: ["S256"],
        issuerParameterSupported: true,
        cimdSupported: true,
        idJagProfileSupported: false,
        metadataSource: "oauth_authorization_server",
        metadataUrl: `${ISSUER}/.well-known/oauth-authorization-server`,
        document: asDocument,
      },
      ...overrides,
    },
  }
}

function respondWith(status: number, body: unknown, headers: Record<string, string> = {}): typeof fetch {
  return (async (url: string, init?: RequestInit) => {
    const sent = new Headers(init?.headers)
    recorded.push({
      url: String(url),
      method: init?.method,
      authorization: sent.get("authorization"),
      client: sent.get("x-ellmgate-client"),
      requestId: sent.get("x-request-id"),
      body: typeof init?.body === "string" ? JSON.parse(init.body) : null,
    })
    return new Response(typeof body === "string" ? body : JSON.stringify(body), {
      status,
      headers: { "Content-Type": "application/json", ...headers },
    })
  }) as unknown as typeof fetch
}

function refusal(code: string): typeof fetch {
  return respondWith(422, { error: { code, message: "refused", status: 422 } }, { "x-ellmgate-error-code": code })
}

beforeEach(() => {
  recorded = []
  gatewayEnv = { GATEWAY_URL: GATEWAY_URL, CONSOLE_TO_GATEWAY_TOKEN }
})

describe("discoverMcpAuthorization asks the gateway", () => {
  test("posts the endpoint and the challenge pointer to the gateway's internal discovery route", async () => {
    await discoverMcpAuthorization({
      mcpUrl: MCP_URL,
      resourceMetadataUrl: `${ISSUER}/.well-known/oauth-protected-resource/v1/sse`,
      fetchImpl: respondWith(200, gatewayAnswer()),
    })
    expect(recorded).toHaveLength(1)
    expect(recorded[0]?.url).toBe(`${GATEWAY_URL}/internal/v1/console/mcp-authorization-discoveries`)
    expect(recorded[0]?.method).toBe("POST")
    expect(recorded[0]?.authorization).toBe(`Bearer ${CONSOLE_TO_GATEWAY_TOKEN}`)
    expect(recorded[0]?.client).toMatch(/^console\/[A-Za-z0-9.+-]+; api=1; rev=1$/)
    expect(recorded[0]?.requestId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
    expect(recorded[0]?.body).toEqual({
      mcpServerUrl: MCP_URL,
      resourceMetadataUrl: `${ISSUER}/.well-known/oauth-protected-resource/v1/sse`,
    })
  })

  test("omits an absent challenge pointer", async () => {
    await discoverMcpAuthorization({
      mcpUrl: MCP_URL,
      resourceMetadataUrl: null,
      fetchImpl: respondWith(200, gatewayAnswer()),
    })
    expect(recorded[0]?.body).toEqual({ mcpServerUrl: MCP_URL })
  })

  test("never contacts the MCP server or its authorisation server itself", async () => {
    await discoverMcpAuthorization({ mcpUrl: MCP_URL, fetchImpl: respondWith(200, gatewayAnswer()) })
    expect(recorded.every((call) => call.url.startsWith(GATEWAY_URL))).toBe(true)
  })

  test("maps the gateway's answer onto the stored discovery record", async () => {
    const discovery = await discoverMcpAuthorization({ mcpUrl: MCP_URL, fetchImpl: respondWith(200, gatewayAnswer()) })
    expect(discovery.error).toBeNull()
    expect(discovery.prm?.sourceUrl).toBe(`${ISSUER}/.well-known/oauth-protected-resource/v1/sse`)
    expect(discovery.prm?.scopesSupported).toEqual(["read:jira-work"])
    expect(discovery.prm?.crossOriginPointerRejected).toBe(false)
    expect(discovery.authorizationServer?.issuer).toBe(ISSUER)
    expect(discovery.authorizationServer?.discoverySource).toBe("oauth_authorization_server")
    expect(discovery.authorizationServer?.pinnedOrigin).toBe(ISSUER)
    expect(discovery.authorizationServer?.cimdSupported).toBe(true)
    expect(discovery.authorizationServer?.serviceDocumentation).toBe("https://docs.github.com/en/apps/oauth-apps")
    expect(discovery.authorizationServer?.raw).toEqual(asDocument)
    expect(discovery.authorizationServer?.metadataHash).toBe(await canonicalJsonDigest(asDocument))
  })
})

describe("discoverMcpAuthorization reports why nothing was found", () => {
  test.each([
    ["mcp_discovery_target_refused", "blocked_target"],
    ["mcp_protected_resource_metadata_unavailable", "no_protected_resource_metadata"],
    ["mcp_protected_resource_mismatch", "protected_resource_mismatch"],
    ["mcp_authorization_server_metadata_unavailable", "no_authorization_server_metadata"],
  ])("a %s refusal reads as %s", async (code, expected) => {
    const discovery = await discoverMcpAuthorization({ mcpUrl: MCP_URL, fetchImpl: refusal(code) })
    expect(discovery).toEqual({ prm: null, authorizationServer: null, error: expected })
  })

  test("an unknown refusal code or a non-422 failure means the gateway is unavailable", async () => {
    const outcomes = await Promise.all(
      [refusal("something_else"), respondWith(401, {}), respondWith(503, {})].map((fetchImpl) =>
        discoverMcpAuthorization({ mcpUrl: MCP_URL, fetchImpl }),
      ),
    )
    expect(outcomes.map((outcome) => outcome.error)).toEqual([
      "gateway_unavailable",
      "gateway_unavailable",
      "gateway_unavailable",
    ])
  })

  test("an unreachable gateway is reported, not thrown", async () => {
    const fetchImpl = (async () => {
      throw new TypeError("fetch failed")
    }) as unknown as typeof fetch
    expect((await discoverMcpAuthorization({ mcpUrl: MCP_URL, fetchImpl })).error).toBe("gateway_unavailable")
  })

  test("an unconfigured gateway is reported without a request", async () => {
    gatewayEnv = {}
    const discovery = await discoverMcpAuthorization({ mcpUrl: MCP_URL, fetchImpl: respondWith(200, gatewayAnswer()) })
    expect(discovery.error).toBe("gateway_not_configured")
    expect(recorded).toHaveLength(0)
  })

  test("a half-configured gateway is unavailable", async () => {
    gatewayEnv = { GATEWAY_URL: GATEWAY_URL }
    const discovery = await discoverMcpAuthorization({ mcpUrl: MCP_URL, fetchImpl: respondWith(200, gatewayAnswer()) })
    expect(discovery.error).toBe("gateway_unavailable")
    expect(recorded).toHaveLength(0)
  })

  test("an answer outside the contract is refused", async () => {
    const widened = await discoverMcpAuthorization({
      mcpUrl: MCP_URL,
      fetchImpl: respondWith(200, gatewayAnswer({ unexpected: true })),
    })
    const unreadable = await discoverMcpAuthorization({ mcpUrl: MCP_URL, fetchImpl: respondWith(200, "not json") })
    expect([widened.error, unreadable.error]).toEqual(["invalid_response", "invalid_response"])
  })

  test("an oversized answer is abandoned", async () => {
    const huge = "x".repeat(1_100_000)
    const discovery = await discoverMcpAuthorization({ mcpUrl: MCP_URL, fetchImpl: respondWith(200, huge) })
    expect(discovery.error).toBe("invalid_response")
  })
})
