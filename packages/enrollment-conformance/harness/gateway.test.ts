import { afterEach, describe, expect, it } from "bun:test"
import { FaultProxy, Gateway, RecordingProxy } from "./gateway"

type Server = ReturnType<typeof Bun.serve>
const servers: { stop: () => void }[] = []

afterEach(() => {
  for (const server of servers.splice(0)) server.stop()
})

function upstream(handler: (request: Request) => Response | Promise<Response>): Server {
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: handler })
  servers.push({ stop: () => server.stop(true) })
  return server
}

function track<T extends { stop: () => void }>(value: T): T {
  servers.push(value)
  return value
}

describe("RecordingProxy", () => {
  it("forwards with X-Forwarded-Host and -Proto and records device headers and refusal codes", async () => {
    const seen: Record<string, string | null>[] = []
    const target = upstream((request) => {
      seen.push({
        host: request.headers.get("x-forwarded-host"),
        proto: request.headers.get("x-forwarded-proto"),
        cert: request.headers.get("x-ellmgate-device-cert"),
        path: new URL(request.url).pathname,
      })
      return new Response(JSON.stringify({ error: "x", code: "device_revoked" }), {
        status: 403,
        headers: { "x-ellmgate-error-code": "device_revoked", "content-type": "application/json" },
      })
    })
    const proxy = track(RecordingProxy.start({ target: `http://127.0.0.1:${target.port}`, port: 0 }))
    const response = await fetch(`${proxy.url}/api/v1/mcp-inventory`, {
      headers: {
        "x-ellmgate-device-cert": "body.sig",
        "x-ellmgate-device-assertion": "1.n.s",
        authorization: "Bearer t",
      },
    })
    expect(response.status).toBe(403)
    expect(response.headers.get("x-ellmgate-error-code")).toBe("device_revoked")
    expect(await response.json()).toEqual({ error: "x", code: "device_revoked" })
    expect(seen).toEqual([
      { host: new URL(proxy.url).host, proto: "http", cert: "body.sig", path: "/api/v1/mcp-inventory" },
    ])
    const [exchange] = proxy.exchanges()
    expect(exchange).toMatchObject({
      method: "GET",
      path: "/api/v1/mcp-inventory",
      status: 403,
      code: "device_revoked",
      carriedCertificate: true,
    })
    expect(JSON.stringify(proxy.exchanges())).not.toContain("Bearer")
  })

  it("waits for the next exchange on a path after a mark", async () => {
    const target = upstream(() => new Response("{}", { status: 200 }))
    const proxy = track(RecordingProxy.start({ target: `http://127.0.0.1:${target.port}`, port: 0 }))
    const mark = proxy.mark()
    const waiting = proxy.nextExchange({ after: mark, pathPrefix: "/api/v1/", timeoutMs: 2000 })
    await fetch(`${proxy.url}/health`)
    await fetch(`${proxy.url}/api/v1/mcp-inventory`, { headers: { "x-ellmgate-device-cert": "c" } })
    const exchange = await waiting
    expect(exchange.path).toBe("/api/v1/mcp-inventory")
    expect(exchange.carriedCertificate).toBe(true)
  })

  it("times out cleanly when nothing reaches the path", async () => {
    const target = upstream(() => new Response("{}", { status: 200 }))
    const proxy = track(RecordingProxy.start({ target: `http://127.0.0.1:${target.port}`, port: 0 }))
    await expect(proxy.nextExchange({ after: proxy.mark(), pathPrefix: "/api/v1/", timeoutMs: 200 })).rejects.toThrow(
      /no request reached \/api\/v1\//,
    )
  })

  it("answers 502 and records status 0 when the gateway is down", async () => {
    const proxy = track(RecordingProxy.start({ target: "http://127.0.0.1:9", port: 0 }))
    const response = await fetch(`${proxy.url}/v1/x`)
    expect(response.status).toBe(502)
    expect(proxy.exchanges()[0]?.status).toBe(0)
  })
})

describe("FaultProxy", () => {
  it("forwards signed console answers byte for byte", async () => {
    const body = '{"v":2,"revocations":[],"nextCursor":null,"pollIntervalSeconds":30}'
    const target = upstream(
      () =>
        new Response(body, {
          status: 200,
          headers: { "x-ellmgate-config-signature": "envelope", "content-type": "application/json" },
        }),
    )
    const proxy = track(FaultProxy.start({ target: `http://127.0.0.1:${target.port}`, port: 0 }))
    const response = await fetch(`${proxy.url}/internal/v1/gateway/enrollment-revocations?limit=500`)
    expect(response.headers.get("x-ellmgate-config-signature")).toBe("envelope")
    expect(await response.text()).toBe(body)
    expect(proxy.feedPolls().map((poll) => poll.outcome)).toEqual(["ok"])
  })

  it("fails exactly the requested number of feed polls and leaves other routes alone", async () => {
    const target = upstream(() => new Response("{}", { status: 200 }))
    const proxy = track(FaultProxy.start({ target: `http://127.0.0.1:${target.port}`, port: 0 }))
    proxy.failFeedPolls(1)
    const feed = `${proxy.url}/internal/v1/gateway/enrollment-revocations?limit=500`
    expect((await fetch(`${proxy.url}/internal/v1/gateway/trusted-issuers`)).status).toBe(200)
    expect((await fetch(feed)).status).toBe(503)
    expect((await fetch(feed)).status).toBe(200)
    expect(proxy.feedPolls().map((poll) => poll.outcome)).toEqual(["failed", "ok"])
    expect(proxy.pendingFailures()).toBe(0)
  })

  it("refuses a negative failure count", () => {
    const target = upstream(() => new Response("{}"))
    const proxy = track(FaultProxy.start({ target: `http://127.0.0.1:${target.port}`, port: 0 }))
    expect(() => proxy.failFeedPolls(-1)).toThrow()
  })
})

describe("Gateway.metric", () => {
  const text = [
    "# HELP gateway_revocation_feed_lag_seconds Lag",
    "# TYPE gateway_revocation_feed_lag_seconds gauge",
    "gateway_revocation_feed_lag_seconds 4.5",
    'gateway_device_assertion_total{outcome="admitted"} 3',
    'gateway_device_assertion_total{outcome="revoked"} 1',
  ].join("\n")

  it("reads an unlabelled gauge", () => {
    expect(Gateway.metric(text, "gateway_revocation_feed_lag_seconds")).toBe(4.5)
  })

  it("reads a labelled series", () => {
    expect(Gateway.metric(text, 'gateway_device_assertion_total{outcome="revoked"}')).toBe(1)
  })

  it("answers null for a missing series", () => {
    expect(Gateway.metric(text, "gateway_revocation_feed_entries")).toBeNull()
  })
})

describe("Gateway.environment", () => {
  const input = {
    port: 18787,
    metricsPort: 19464,
    consoleUrl: "http://127.0.0.1:15999",
    anchor: "k1_AAAAAAAAAAAAAAAA:BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB",
    databaseUrl: "postgres://gateway:pw@127.0.0.1:5432/ellmgate_gateway_conformance_test",
    redisUrl: "redis://127.0.0.1:6379/5",
    gatewayToConsoleToken: "g".repeat(32),
    consoleToGatewayToken: "c".repeat(32),
    encryptionKey: "e".repeat(64),
    logDir: "/tmp/gw",
  }

  it("runs managed, pinned trust behind the recording proxy", () => {
    const env = Gateway.environment(input)
    expect(env.GATEWAY_CONFIG_TRUST_ANCHOR).toBe(input.anchor)
    expect(env.GATEWAY_ADMIN_CONSOLE_URL).toBe(input.consoleUrl)
    expect(env.GATEWAY_TRUSTED_PROXY_CIDRS).toBe("127.0.0.1/32")
    expect(env.GATEWAY_BIND_ADDR).toBe("127.0.0.1:18787")
    expect(env.GATEWAY_METRICS_BIND_ADDR).toBe("127.0.0.1:19464")
    expect(env.GATEWAY_ALLOW_UNSIGNED_TRUST).toBe("false")
    expect(env.GATEWAY_ALLOW_PLAINTEXT_CONSOLE_URL).toBe("true")
    expect(env.GATEWAY_ALLOW_INSECURE_OIDC).toBeUndefined()
    expect(env.GATEWAY_OIDC_ISSUER).toBeUndefined()
    expect(env.GATEWAY_OIDC_DISCOVERY_URL).toBeUndefined()
  })

  it("hands the gateway one Bearer secret per direction and no shared token", () => {
    const env = Gateway.environment(input)
    expect(env.GATEWAY_TO_CONSOLE_TOKEN).toBe(input.gatewayToConsoleToken)
    expect(env.CONSOLE_TO_GATEWAY_TOKEN).toBe(input.consoleToGatewayToken)
    expect(Object.keys(env)).not.toContain("GATEWAY_" + "SERVICE_TOKEN")
  })

  it("refuses the same secret for both directions", () => {
    expect(() => Gateway.environment({ ...input, consoleToGatewayToken: input.gatewayToConsoleToken })).toThrow(
      /different/,
    )
  })

  it("refuses a database whose name does not say test", () => {
    expect(() => Gateway.environment({ ...input, databaseUrl: "postgres://g:p@127.0.0.1/ellmgate_gateway" })).toThrow(
      /test/,
    )
  })

  it("refuses a malformed pin before starting anything", () => {
    expect(() => Gateway.environment({ ...input, anchor: "not-a-pin" })).toThrow(/pin/)
  })
})
