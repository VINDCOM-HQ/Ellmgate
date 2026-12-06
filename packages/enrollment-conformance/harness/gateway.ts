import { join } from "node:path"
import { DeviceClient } from "./client-key"
import { Processes, type Managed } from "./processes"
import type { GatewayVerdict } from "./steps"
import { Timing, systemClock } from "./timing"

const HOP_BY_HOP = new Set([
  "host",
  "connection",
  "keep-alive",
  "content-length",
  "transfer-encoding",
  "upgrade",
  "te",
  "trailer",
])
const FEED_PATH = "/internal/v1/gateway/enrollment-revocations"
const PIN = /^k1_[A-Za-z0-9_-]{16}:[A-Za-z0-9_-]{43}$/
const TEST_DATABASE = /test/i
const CERT_HEADER = "x-ellmgate-device-cert"
const ASSERTION_HEADER = "x-ellmgate-device-assertion"
const CODE_HEADER = "x-ellmgate-error-code"
const PROXY_IDLE_TIMEOUT_SECONDS = 255
const PROBE_PROOF_KEY = DeviceClient.generateKey()

export type Exchange = {
  readonly seq: number
  readonly method: string
  readonly path: string
  readonly status: number
  readonly code: string | null
  readonly carriedCertificate: boolean
  readonly carriedAssertion: boolean
  readonly at: number
}

export type FeedPoll = { readonly at: number; readonly outcome: "ok" | "failed" }

type Started = { readonly url: string; readonly port: number; readonly stop: () => void }

function copyHeaders(source: Headers, extra: Record<string, string>): Headers {
  const headers = new Headers()
  source.forEach((value, name) => {
    if (!HOP_BY_HOP.has(name.toLowerCase())) headers.append(name, value)
  })
  for (const [name, value] of Object.entries(extra)) headers.set(name, value)
  return headers
}

async function forward(request: Request, target: string, extra: Record<string, string>): Promise<Response> {
  const incoming = new URL(request.url)
  const method = request.method.toUpperCase()
  const body = method === "GET" || method === "HEAD" ? undefined : await request.arrayBuffer()
  const upstream = await fetch(`${target}${incoming.pathname}${incoming.search}`, {
    method,
    headers: copyHeaders(request.headers, extra),
    body,
    redirect: "manual",
    decompress: false,
  })
  const bytes = await upstream.arrayBuffer()
  return new Response(bytes, { status: upstream.status, headers: copyHeaders(upstream.headers, {}) })
}

function serve(port: number, handler: (request: Request) => Promise<Response>): Started {
  const server = Bun.serve({ hostname: "127.0.0.1", port, idleTimeout: PROXY_IDLE_TIMEOUT_SECONDS, fetch: handler })
  return { url: `http://127.0.0.1:${server.port}`, port: server.port ?? port, stop: () => server.stop(true) }
}

export namespace RecordingProxy {
  export type Handle = Started & {
    readonly exchanges: () => readonly Exchange[]
    readonly mark: () => number
    readonly nextExchange: (input: {
      readonly after: number
      readonly pathPrefix: string
      readonly timeoutMs: number
    }) => Promise<Exchange>
  }

  export function start(input: { readonly target: string; readonly port: number }): Handle {
    const log: Exchange[] = []
    let seq = 0
    let host = ""
    const started = serve(input.port, async (request) => {
      const path = new URL(request.url).pathname
      const record = (status: number, code: string | null) =>
        log.push({
          seq: ++seq,
          method: request.method.toUpperCase(),
          path,
          status,
          code,
          carriedCertificate: request.headers.has(CERT_HEADER),
          carriedAssertion: request.headers.has(ASSERTION_HEADER),
          at: Date.now(),
        })
      try {
        const response = await forward(request, input.target, { "x-forwarded-host": host, "x-forwarded-proto": "http" })
        record(response.status, response.headers.get(CODE_HEADER))
        return response
      } catch {
        record(0, null)
        return new Response("gateway unreachable", { status: 502 })
      }
    })
    host = new URL(started.url).host
    return {
      ...started,
      exchanges: () => [...log],
      mark: () => seq,
      nextExchange: async ({ after, pathPrefix, timeoutMs }) => {
        const outcome = await Timing.pollUntil(
          async () => log.find((entry) => entry.seq > after && entry.path.startsWith(pathPrefix)) ?? null,
          (entry) => entry !== null,
          { intervalMs: 50, timeoutMs, clock: systemClock },
        )
        if (outcome.kind === "accepted" && outcome.value) return outcome.value
        throw new Error(`no request reached ${pathPrefix} within ${timeoutMs} ms`)
      },
    }
  }
}

export namespace FaultProxy {
  export type Handle = Started & {
    readonly failFeedPolls: (count: number) => void
    readonly pendingFailures: () => number
    readonly feedPolls: () => readonly FeedPoll[]
  }

  export function start(input: { readonly target: string; readonly port: number }): Handle {
    const polls: FeedPoll[] = []
    let failures = 0
    const started = serve(input.port, async (request) => {
      const isFeed = new URL(request.url).pathname === FEED_PATH
      if (isFeed && failures > 0) {
        failures -= 1
        polls.push({ at: Date.now(), outcome: "failed" })
        return new Response(JSON.stringify({ error: "injected failure" }), { status: 503 })
      }
      const response = await forward(request, input.target, {})
      if (isFeed) polls.push({ at: Date.now(), outcome: response.ok ? "ok" : "failed" })
      return response
    })
    return {
      ...started,
      failFeedPolls: (count) => {
        if (!Number.isInteger(count) || count < 0) throw new Error("failure count must be a non-negative integer")
        failures = count
      },
      pendingFailures: () => failures,
      feedPolls: () => [...polls],
    }
  }
}

export namespace Gateway {
  export type EnvironmentInput = {
    readonly port: number
    readonly metricsPort: number
    readonly consoleUrl: string
    readonly anchor: string
    readonly databaseUrl: string
    readonly redisUrl: string
    readonly gatewayToConsoleToken: string
    readonly consoleToGatewayToken: string
    readonly encryptionKey: string
    readonly logDir: string
  }

  export type Handle = {
    readonly url: string
    readonly managed: Managed
    readonly metrics: () => Promise<string>
    readonly waitFeedSynced: (timeoutMs: number) => Promise<void>
    readonly stop: () => Promise<void>
  }

  export function environment(input: EnvironmentInput): Record<string, string> {
    if (!PIN.test(input.anchor)) throw new Error("GATEWAY_CONFIG_TRUST_ANCHOR must be the console's kid:publicKey pin")
    const name = new URL(input.databaseUrl).pathname.slice(1)
    if (!TEST_DATABASE.test(name)) throw new Error("the gateway database name must contain 'test'")
    if (input.gatewayToConsoleToken === input.consoleToGatewayToken) {
      throw new Error("the gateway service tokens must be different secrets, one per direction")
    }
    return {
      GATEWAY_BIND_ADDR: `127.0.0.1:${input.port}`,
      GATEWAY_METRICS_BIND_ADDR: `127.0.0.1:${input.metricsPort}`,
      GATEWAY_DATABASE_URL: input.databaseUrl,
      GATEWAY_REDIS_URL: input.redisUrl,
      GATEWAY_ADMIN_CONSOLE_URL: input.consoleUrl,
      GATEWAY_TO_CONSOLE_TOKEN: input.gatewayToConsoleToken,
      CONSOLE_TO_GATEWAY_TOKEN: input.consoleToGatewayToken,
      GATEWAY_ENCRYPTION_KEY: input.encryptionKey,
      GATEWAY_CONFIG_TRUST_ANCHOR: input.anchor,
      GATEWAY_ALLOW_UNSIGNED_TRUST: "false",
      GATEWAY_ALLOW_PLAINTEXT_CONSOLE_URL: "true",
      GATEWAY_TRUSTED_PROXY_CIDRS: "127.0.0.1/32",
      GATEWAY_LOG_LEVEL: "info",
      GATEWAY_LOG_DIR: input.logDir,
    }
  }

  export function metric(text: string, series: string): number | null {
    for (const line of text.split("\n")) {
      if (line.startsWith("#")) continue
      const space = line.lastIndexOf(" ")
      if (space > 0 && line.slice(0, space) === series) {
        const value = Number(line.slice(space + 1))
        return Number.isFinite(value) ? value : null
      }
    }
    return null
  }

  export async function start(input: {
    readonly binary: string
    readonly environment: Record<string, string>
    readonly logDir: string
  }): Promise<Handle> {
    const bind = input.environment.GATEWAY_BIND_ADDR
    if (!bind) throw new Error("GATEWAY_BIND_ADDR is required")
    const metricsBind = input.environment.GATEWAY_METRICS_BIND_ADDR
    if (!metricsBind) throw new Error("GATEWAY_METRICS_BIND_ADDR is required")
    const url = `http://${bind}`
    const managed = Processes.spawnLogged(
      [input.binary],
      { ...Processes.baseEnv(), ...input.environment },
      join(input.logDir, "gateway.log"),
    )
    await Processes.waitForHttp(`${url}/health`, 300_000, (status) => status === 200)
    const metrics = async () => (await fetch(`http://${metricsBind}/metrics`)).text()
    return {
      url,
      managed,
      metrics,
      stop: managed.stop,
      waitFeedSynced: async (timeoutMs) => {
        const outcome = await Timing.pollUntil(
          async () => metric(await metrics(), "gateway_revocation_feed_lag_seconds"),
          (lag) => lag !== null && lag >= 0,
          { intervalMs: 1000, timeoutMs, clock: systemClock },
        )
        if (outcome.kind === "timeout") throw new Error("the gateway revocation feed never synced")
      },
    }
  }

  export async function probe(input: {
    readonly baseUrl: string
    readonly path: string
    readonly bearer: string
    readonly device: { readonly key: DeviceClient.Key; readonly certificate: string } | null
    readonly timeoutMs?: number
  }): Promise<GatewayVerdict> {
    const url = `${input.baseUrl}${input.path}`
    const headers: Record<string, string> = {
      authorization: `Bearer ${input.bearer}`,
      accept: "application/json",
      [DeviceClient.DEVICE_PROOF_HEADER]: await DeviceClient.gatewayDeviceProof(await PROBE_PROOF_KEY, {
        htm: "GET",
        htu: url,
        bearer: input.bearer,
      }),
    }
    if (input.device) {
      headers["x-ellmgate-device-cert"] = input.device.certificate
      headers["x-ellmgate-device-assertion"] = await DeviceClient.assertion(input.device.key, {
        htm: "GET",
        htu: url,
        bearer: input.bearer,
      })
    }
    try {
      const response = await fetch(url, {
        headers,
        redirect: "manual",
        signal: AbortSignal.timeout(input.timeoutMs ?? 30_000),
      })
      await response.arrayBuffer()
      return {
        status: response.status,
        code: response.headers.get(CODE_HEADER),
        carriedCertificate: input.device !== null,
        at: Date.now(),
      }
    } catch {
      return { status: 0, code: null, carriedCertificate: input.device !== null, at: Date.now() }
    }
  }
}
