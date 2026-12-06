import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test"

const SERVER_ID = "11110000-0000-4000-8000-0000000000b1"
const CONSOLE_TO_GATEWAY_TOKEN = "console-to-gateway-0123456789abcdef0123456789"
const GATEWAY_TO_CONSOLE_TOKEN = "gateway-to-console-0123456789abcdef0123456789"
const GATEWAY_URL = "https://gateway.example.internal"

let gatewayEnv: Record<string, string | undefined> = {}

mock.module("#runtime-env", () => ({
  env: () => ({ ...gatewayEnv }),
}))

const { ApiError } = await import("#lib/server/api-utils.ts")
const { MCP_CREDENTIAL_PURGE_UNAVAILABLE_CODE, MCP_CREDENTIAL_PURGE_UNUSABLE_CODE, purgeMcpServerCredentials } =
  await import("#lib/server/mcp-credential-purge.ts")

interface Recorded {
  readonly url: string
  readonly method: string | undefined
  readonly authorization: string | null
  readonly retiredServiceHeader: string | null
  readonly client: string | null
  readonly requestId: string | null
  readonly body: unknown
}

const recorded: Recorded[] = []

function successBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    data: {
      mcpServerId: SERVER_ID,
      credentialsPurged: 3,
      principalsAffected: 2,
      upstreamRevocation: { outcome: "succeeded", reason: null, tokensRevoked: 5, tokensFailed: 0 },
      ...overrides,
    },
  }
}

function respondWith(status: number, body: unknown): typeof fetch {
  return (async (url: string, init?: RequestInit) => {
    const headers = new Headers(init?.headers)
    recorded.push({
      url: String(url),
      method: init?.method,
      authorization: headers.get("authorization"),
      retiredServiceHeader: headers.get("x-gateway-service-token"),
      client: headers.get("x-ellmgate-client"),
      requestId: headers.get("x-request-id"),
      body: typeof init?.body === "string" ? JSON.parse(init.body) : null,
    })
    return new Response(typeof body === "string" ? body : JSON.stringify(body), {
      status,
      headers: { "Content-Type": "application/json" },
    })
  }) as unknown as typeof fetch
}

function refuseToConnect(): typeof fetch {
  return (async () => {
    throw new TypeError("fetch failed")
  }) as unknown as typeof fetch
}

beforeEach(() => {
  recorded.length = 0
  gatewayEnv = {
    GATEWAY_URL: GATEWAY_URL,
    CONSOLE_TO_GATEWAY_TOKEN,
    GATEWAY_TO_CONSOLE_TOKEN,
  }
})

afterEach(() => {
  gatewayEnv = {}
})

async function purge(fetchImpl: typeof fetch, serverName = "github") {
  return purgeMcpServerCredentials({
    mcpServerId: SERVER_ID,
    serverName,
    actor: "admin@ellmgate.invalid",
    fetchImpl,
  })
}

describe("purgeMcpServerCredentials — the request", () => {
  test("addresses the gateway's service surface, outside /v1, with no tenant on the wire", async () => {
    await purge(respondWith(200, successBody()))
    expect(recorded[0]?.url).toBe(`${GATEWAY_URL}/internal/v1/console/mcp-servers/${SERVER_ID}/credential-purges`)
    expect(recorded[0]?.url).not.toContain("/api/")
    expect(recorded[0]?.url).not.toContain("/tenants/")
    expect(recorded[0]?.method).toBe("POST")
  })

  test("authenticates with the console-to-gateway token as a Bearer credential, never a custom header", async () => {
    await purge(respondWith(200, successBody()))
    expect(recorded[0]?.authorization).toBe(`Bearer ${CONSOLE_TO_GATEWAY_TOKEN}`)
    expect(recorded[0]?.authorization).not.toContain(GATEWAY_TO_CONSOLE_TOKEN)
    expect(recorded[0]?.retiredServiceHeader).toBeNull()
    expect(recorded[0]?.client).toMatch(/^console\/[A-Za-z0-9.+-]+; api=1; rev=1$/)
    expect(recorded[0]?.requestId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
  })

  test("names the server so the gateway can revoke upstream before the row is gone", async () => {
    await purge(respondWith(200, successBody()))
    expect(recorded[0]?.body).toEqual({ serverName: "github", actor: "admin@ellmgate.invalid" })
  })

  test("percent-encodes the server id rather than pasting it into the path", async () => {
    await purgeMcpServerCredentials({
      mcpServerId: "a b/../c",
      serverName: null,
      actor: null,
      fetchImpl: respondWith(200, successBody({ mcpServerId: "a b/../c" })),
    })
    expect(recorded[0]?.url).toContain("a%20b%2F..%2Fc")
    expect(recorded[0]?.url.endsWith("/credential-purges")).toBe(true)
  })

  test("omits an absent server name and actor rather than sending empty strings", async () => {
    await purgeMcpServerCredentials({
      mcpServerId: SERVER_ID,
      serverName: null,
      actor: null,
      fetchImpl: respondWith(200, successBody()),
    })
    expect(recorded[0]?.body).toEqual({})
  })
})

describe("purgeMcpServerCredentials — the answer", () => {
  test("reports what the gateway purged and what it revoked upstream", async () => {
    const result = await purge(respondWith(200, successBody()))
    expect(result).toEqual({
      status: "purged",
      credentialsPurged: 3,
      principalsAffected: 2,
      upstreamRevocation: "succeeded",
      upstreamRevocationReason: null,
      upstreamTokensRevoked: 5,
      upstreamTokensFailed: 0,
    })
  })

  test("carries a partial upstream failure through rather than reporting a clean purge", async () => {
    const result = await purge(
      respondWith(
        200,
        successBody({
          upstreamRevocation: { outcome: "failed", reason: null, tokensRevoked: 4, tokensFailed: 1 },
        }),
      ),
    )
    expect(result).toMatchObject({
      status: "purged",
      upstreamRevocation: "failed",
      upstreamTokensFailed: 1,
    })
  })

  test("carries the reason a purge attempted no upstream revocation", async () => {
    const result = await purge(
      respondWith(
        200,
        successBody({
          upstreamRevocation: {
            outcome: "not_attempted",
            reason: "no_revocation_endpoint",
            tokensRevoked: 0,
            tokensFailed: 0,
          },
        }),
      ),
    )
    expect(result).toMatchObject({
      upstreamRevocation: "not_attempted",
      upstreamRevocationReason: "no_revocation_endpoint",
    })
  })

  test("a purge that found nothing is a success, not a failure", async () => {
    const result = await purge(
      respondWith(
        200,
        successBody({
          credentialsPurged: 0,
          principalsAffected: 0,
          upstreamRevocation: {
            outcome: "not_attempted",
            reason: "no_stored_credentials",
            tokensRevoked: 0,
            tokensFailed: 0,
          },
        }),
      ),
    )
    expect(result).toMatchObject({ status: "purged", credentialsPurged: 0 })
  })
})

describe("purgeMcpServerCredentials — refusals", () => {
  test("a free-text upstream revocation reason is an unusable reply", async () => {
    const error = (await purge(
      respondWith(
        200,
        successBody({
          upstreamRevocation: {
            outcome: "not_attempted",
            reason: "The provider has no revocation endpoint",
            tokensRevoked: 0,
            tokensFailed: 0,
          },
        }),
      ),
    ).catch((e) => e)) as InstanceType<typeof ApiError>
    expect(error).toBeInstanceOf(ApiError)
    expect(error.status).toBe(502)
    expect(error.code).toBe(MCP_CREDENTIAL_PURGE_UNUSABLE_CODE)
  })

  test("an unreachable gateway refuses, so the caller cannot delete behind its back", async () => {
    const error = (await purge(refuseToConnect()).catch((e) => e)) as InstanceType<typeof ApiError>
    expect(error).toBeInstanceOf(ApiError)
    expect(error.status).toBe(503)
    expect(error.code).toBe(MCP_CREDENTIAL_PURGE_UNAVAILABLE_CODE)
  })

  for (const status of [401, 403, 404, 500, 502, 503]) {
    test(`a gateway ${status} refuses rather than being read as a purge`, async () => {
      const error = (await purge(respondWith(status, { error: "nope" })).catch((e) => e)) as InstanceType<
        typeof ApiError
      >
      expect(error.status).toBe(503)
      expect(error.code).toBe(MCP_CREDENTIAL_PURGE_UNAVAILABLE_CODE)
    })
  }

  test("a 200 of the wrong shape is unusable, never coerced to zero", async () => {
    for (const body of [
      "not json",
      {},
      successBody({ credentialsPurged: undefined }),
      successBody({ credentialsPurged: -1 }),
      successBody({ upstreamRevocation: undefined }),
      successBody({ upstreamRevocation: { outcome: "maybe", tokensRevoked: 0, tokensFailed: 0 } }),
    ]) {
      const error = (await purge(respondWith(200, body)).catch((e) => e)) as InstanceType<typeof ApiError>
      expect(error).toBeInstanceOf(ApiError)
      expect(error.status).toBe(502)
      expect(error.code).toBe(MCP_CREDENTIAL_PURGE_UNUSABLE_CODE)
    }
  })

  test("a 200 naming a different server is unusable", async () => {
    const error = (await purge(
      respondWith(200, successBody({ mcpServerId: "22220000-0000-4000-8000-0000000000b9" })),
    ).catch((e) => e)) as InstanceType<typeof ApiError>
    expect(error.status).toBe(502)
    expect(error.code).toBe(MCP_CREDENTIAL_PURGE_UNUSABLE_CODE)
  })

  test("never relays the gateway's own message text to the caller", async () => {
    const error = (await purge(
      respondWith(500, { error: "relation mcp_user_credentials does not exist at /srv/gateway/src/db.rs:41" }),
    ).catch((e) => e)) as InstanceType<typeof ApiError>
    expect(error.message).not.toContain("mcp_user_credentials")
    expect(error.message).not.toContain("/srv/gateway")
  })
})

describe("purgeMcpServerCredentials — deployments with no gateway", () => {
  test("skips when no gateway integration is configured at all", async () => {
    gatewayEnv = {}
    const result = await purge(respondWith(200, successBody()))
    expect(result).toEqual({ status: "skipped", reason: "gateway_not_configured" })
    expect(recorded).toEqual([])
  })

  test("refuses a half-configured gateway rather than silently skipping it", async () => {
    for (const missing of ["GATEWAY_URL", "CONSOLE_TO_GATEWAY_TOKEN"]) {
      gatewayEnv = { GATEWAY_URL: GATEWAY_URL, CONSOLE_TO_GATEWAY_TOKEN, [missing]: undefined }
      const error = (await purge(respondWith(200, successBody())).catch((e) => e)) as InstanceType<typeof ApiError>
      expect(error).toBeInstanceOf(ApiError)
      expect(error.status).toBe(503)
      expect(error.code).toBe(MCP_CREDENTIAL_PURGE_UNAVAILABLE_CODE)
      expect(recorded).toEqual([])
    }
  })

  test("never addresses the gateway with only the gateway-to-console token", async () => {
    gatewayEnv = { GATEWAY_URL: GATEWAY_URL, GATEWAY_TO_CONSOLE_TOKEN }
    const error = (await purge(respondWith(200, successBody())).catch((e) => e)) as InstanceType<typeof ApiError>
    expect(error.status).toBe(503)
    expect(recorded).toEqual([])
  })
})
