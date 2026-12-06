import { beforeEach, describe, expect, test } from "bun:test"

import {
  applicationTypeForRedirectUri,
  deregisterMcpDynamicClient,
  registerMcpDynamicClient,
} from "./mcp-oauth-dynamic-registration"

const REGISTRATION_ENDPOINT = "https://mcp.atlassian.com/v1/register"
const MANAGEMENT_URI = "https://mcp.atlassian.com/v1/register/issued-client"
const REDIRECT_URI = "https://gateway.example.com/mcp/oauth/callback"
const REGISTRATION_ACCESS_TOKEN = "rat-do-not-log-me"

interface Call {
  url: string
  init: RequestInit | undefined
}

let calls: Call[] = []

function responder(response: Response | Error): typeof fetch {
  return (async (url: URL | RequestInfo, init?: RequestInit) => {
    calls.push({ url: String(url), init })
    if (response instanceof Error) throw response
    return response.clone()
  }) as unknown as typeof fetch
}

function jsonResponse(body: unknown, status = 201): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } })
}

function registrationDocument(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    client_id: "issued-client",
    registration_access_token: REGISTRATION_ACCESS_TOKEN,
    registration_client_uri: MANAGEMENT_URI,
    ...overrides,
  }
}

async function register(
  response: Response | Error,
  overrides: Record<string, unknown> = {},
): Promise<Awaited<ReturnType<typeof registerMcpDynamicClient>>> {
  return registerMcpDynamicClient({
    registrationEndpoint: REGISTRATION_ENDPOINT,
    redirectUri: REDIRECT_URI,
    scopes: ["read:jira-work", "offline_access"],
    label: "Atlassian",
    fetchImpl: responder(response),
    ...overrides,
  })
}

function requestBody(call: Call | undefined): Record<string, unknown> {
  const body = call?.init?.body
  return typeof body === "string" ? (JSON.parse(body) as Record<string, unknown>) : {}
}

beforeEach(() => {
  calls = []
})

describe("applicationTypeForRedirectUri — the value SEP-837 makes a MUST", () => {
  test("a loopback callback registers as a native application", () => {
    for (const redirectUri of [
      "http://localhost:7788/mcp/oauth/callback",
      "http://127.0.0.1:7788/mcp/oauth/callback",
      "http://[::1]:7788/mcp/oauth/callback",
    ]) {
      expect(applicationTypeForRedirectUri(redirectUri)).toBe("native")
    }
  })

  test("anything else registers as a web application", () => {
    expect(applicationTypeForRedirectUri(REDIRECT_URI)).toBe("web")
    expect(applicationTypeForRedirectUri("not a url")).toBe("web")
  })
})

describe("registerMcpDynamicClient — RFC 7591 at provisioning time", () => {
  test("posts the same registration request the gateway sends, so the two agree", async () => {
    await register(jsonResponse(registrationDocument()))
    expect(calls).toHaveLength(1)
    expect(calls[0]?.url).toBe(REGISTRATION_ENDPOINT)
    expect(calls[0]?.init?.method).toBe("POST")
    expect(requestBody(calls[0])).toEqual({
      client_name: "Atlassian",
      redirect_uris: [REDIRECT_URI],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
      application_type: "web",
      scope: "read:jira-work offline_access",
    })
  })

  test("states application_type native when the callback is a loopback address", async () => {
    await register(jsonResponse(registrationDocument()), { redirectUri: "http://127.0.0.1:7788/mcp/oauth/callback" })
    expect(requestBody(calls[0]).application_type).toBe("native")
  })

  test("carries an abort signal so a silent upstream cannot hold the save open", async () => {
    await register(jsonResponse(registrationDocument()))
    expect(calls[0]?.init?.signal).toBeInstanceOf(AbortSignal)
  })

  test("returns the issued identity, the registration access token and the management URI", async () => {
    const result = await register(
      jsonResponse(
        registrationDocument({ client_secret: "issued-secret", token_endpoint_auth_method: "client_secret_post" }),
      ),
    )
    expect(result).toEqual({
      status: "registered",
      registration: {
        clientId: "issued-client",
        clientSecret: "issued-secret",
        tokenEndpointAuthMethod: "client_secret_post",
        registrationAccessToken: REGISTRATION_ACCESS_TOKEN,
        registrationClientUri: MANAGEMENT_URI,
      },
    })
  })

  test("a public client with no issued secret authenticates with none, whatever the response claims", async () => {
    const result = await register(
      jsonResponse(registrationDocument({ token_endpoint_auth_method: "client_secret_basic" })),
    )
    expect(result).toMatchObject({
      status: "registered",
      registration: { clientSecret: null, tokenEndpointAuthMethod: "none" },
    })
  })

  test("defaults a secret-bearing registration that states no method to client_secret_post", async () => {
    const result = await register(jsonResponse(registrationDocument({ client_secret: "issued-secret" })))
    expect(result).toMatchObject({
      status: "registered",
      registration: { tokenEndpointAuthMethod: "client_secret_post" },
    })
  })

  test("an authorisation server that offers no RFC 7592 management leaves both fields null", async () => {
    const result = await register(jsonResponse({ client_id: "issued-client" }))
    expect(result).toMatchObject({
      status: "registered",
      registration: { registrationAccessToken: null, registrationClientUri: null },
    })
  })
})

describe("registerMcpDynamicClient — SSRF, because the endpoint is discovered not configured", () => {
  test("refuses a registration endpoint on a private, loopback or metadata address without sending anything", async () => {
    for (const registrationEndpoint of [
      "https://127.0.0.1/register",
      "https://localhost/register",
      "https://10.1.2.3/register",
      "https://192.168.1.10/register",
      "https://169.254.169.254/register",
      "https://[::1]/register",
    ]) {
      calls = []
      const result = await register(jsonResponse(registrationDocument()), { registrationEndpoint })
      expect(result).toEqual({ status: "failed", failure: "blocked_target" })
      expect(calls).toEqual([])
    }
  })

  test("refuses a registration endpoint that is not https", async () => {
    for (const registrationEndpoint of [
      "http://mcp.atlassian.com/v1/register",
      "file:///etc/passwd",
      "not a url",
      "",
    ]) {
      calls = []
      const result = await register(jsonResponse(registrationDocument()), { registrationEndpoint })
      expect(result).toEqual({ status: "failed", failure: "blocked_target" })
      expect(calls).toEqual([])
    }
  })

  test("drops a management URI the console could never safely call, and the token with it", async () => {
    for (const registration_client_uri of [
      "http://mcp.atlassian.com/v1/register/issued-client",
      "https://127.0.0.1/v1/register/issued-client",
      "https://192.168.0.9/v1/register/issued-client",
      "gopher://mcp.atlassian.com/register",
    ]) {
      const result = await register(jsonResponse(registrationDocument({ registration_client_uri })))
      expect(result).toMatchObject({
        status: "registered",
        registration: { registrationAccessToken: null, registrationClientUri: null },
      })
    }
  })
})

describe("registerMcpDynamicClient — failures are reported, never guessed", () => {
  test("a refusal from the authorisation server is reported as refused", async () => {
    for (const status of [400, 401, 403, 429, 500]) {
      const result = await register(jsonResponse({ error: "invalid_client_metadata" }, status))
      expect(result).toEqual({ status: "failed", failure: "refused" })
    }
  })

  test("an unreachable endpoint is reported as unreachable", async () => {
    const result = await register(new Error("connect ECONNREFUSED"))
    expect(result).toEqual({ status: "failed", failure: "unreachable" })
  })

  test("a response that is not JSON, or carries no client id, is unreadable", async () => {
    for (const body of ["<html>nope</html>", JSON.stringify({}), JSON.stringify({ client_id: "   " })]) {
      const result = await register(new Response(body, { status: 201 }))
      expect(result).toEqual({ status: "failed", failure: "unreadable" })
    }
  })

  test("a response larger than the cap is refused rather than parsed", async () => {
    const oversized = JSON.stringify({
      client_id: "issued-client",
      padding: "p".repeat(200_000),
    })
    const result = await register(new Response(oversized, { status: 201 }))
    expect(result).toEqual({ status: "failed", failure: "unreadable" })
  })
})

describe("deregisterMcpDynamicClient — RFC 7592, so a client can be reclaimed", () => {
  async function deregister(
    response: Response | Error,
    overrides: Record<string, unknown> = {},
  ): Promise<Awaited<ReturnType<typeof deregisterMcpDynamicClient>>> {
    return deregisterMcpDynamicClient({
      registrationClientUri: MANAGEMENT_URI,
      registrationAccessToken: REGISTRATION_ACCESS_TOKEN,
      fetchImpl: responder(response),
      ...overrides,
    })
  }

  test("sends DELETE to the management URI bearing the registration access token", async () => {
    await deregister(new Response(null, { status: 204 }))
    expect(calls).toHaveLength(1)
    expect(calls[0]?.url).toBe(MANAGEMENT_URI)
    expect(calls[0]?.init?.method).toBe("DELETE")
    expect(new Headers(calls[0]?.init?.headers).get("Authorization")).toBe(`Bearer ${REGISTRATION_ACCESS_TOKEN}`)
    expect(calls[0]?.init?.signal).toBeInstanceOf(AbortSignal)
  })

  test("treats any success, and a client the server no longer knows, as reclaimed", async () => {
    for (const status of [200, 204, 404]) {
      expect(await deregister(new Response(null, { status }))).toEqual({ status: "deregistered" })
    }
  })

  test("reports a refusal rather than claiming the orphan was reclaimed", async () => {
    for (const status of [401, 403, 405, 500]) {
      expect(await deregister(new Response(null, { status }))).toEqual({ status: "failed", failure: "refused" })
    }
  })

  test("reports an unreachable management endpoint", async () => {
    expect(await deregister(new Error("socket hang up"))).toEqual({ status: "failed", failure: "unreachable" })
  })

  test("refuses a management URI that is not a permitted public https address, without sending the token", async () => {
    for (const registrationClientUri of [
      "http://mcp.atlassian.com/v1/register/issued-client",
      "https://127.0.0.1/v1/register/issued-client",
      "https://10.0.0.5/v1/register/issued-client",
      "not a url",
    ]) {
      calls = []
      const result = await deregister(new Response(null, { status: 204 }), { registrationClientUri })
      expect(result).toEqual({ status: "failed", failure: "blocked_target" })
      expect(calls).toEqual([])
    }
  })
})
