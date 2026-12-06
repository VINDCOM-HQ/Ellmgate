import { errorResponse as houseErrorResponse } from "@vindcom/platform-core/http/error-body"
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test"

const TENANT_A = "a0000000-0000-1000-8000-000000000001"
const FOREIGN_TENANT = "f0000000-0000-1000-8000-00000000000f"
const VALID_BEARER = "Bearer agent-test-token-0123456789"
const changed = (source: string) => JSON.stringify({ source, changedAt: "2023-11-14T22:13:20.000Z" })

class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message)
  }
}

type MessageListener = (channel: string, message: string) => void
type ErrorListener = (err: Error) => void

class FakeRedisBus {
  private subscribers = new Map<string, Set<FakeRedisClient>>()

  createClient(): FakeRedisClient {
    return new FakeRedisClient(this)
  }

  addSubscription(channel: string, client: FakeRedisClient): void {
    const set = this.subscribers.get(channel) ?? new Set<FakeRedisClient>()
    set.add(client)
    this.subscribers.set(channel, set)
  }

  removeSubscription(channel: string, client: FakeRedisClient): void {
    this.subscribers.get(channel)?.delete(client)
  }

  publish(channel: string, message: string): void {
    for (const client of this.subscribers.get(channel) ?? []) {
      client.receive(channel, message)
    }
  }

  subscriberCount(channel: string): number {
    return this.subscribers.get(channel)?.size ?? 0
  }
}

class FakeRedisClient {
  closed = false
  quitCalls = 0
  disconnectCalls = 0
  private messageListeners: MessageListener[] = []
  private errorListeners: ErrorListener[] = []
  private subscribedChannels = new Set<string>()

  constructor(private readonly bus: FakeRedisBus) {}

  on(event: "message" | "error", listener: MessageListener | ErrorListener): this {
    if (event === "message") this.messageListeners.push(listener as MessageListener)
    if (event === "error") this.errorListeners.push(listener as ErrorListener)
    return this
  }

  removeListener(event: "message" | "error", listener: MessageListener | ErrorListener): this {
    if (event === "message") this.messageListeners = this.messageListeners.filter((l) => l !== listener)
    if (event === "error") this.errorListeners = this.errorListeners.filter((l) => l !== listener)
    return this
  }

  async subscribe(channel: string): Promise<number> {
    this.subscribedChannels.add(channel)
    this.bus.addSubscription(channel, this)
    return this.subscribedChannels.size
  }

  async unsubscribe(channel: string): Promise<number> {
    this.subscribedChannels.delete(channel)
    this.bus.removeSubscription(channel, this)
    return this.subscribedChannels.size
  }

  async quit(): Promise<"OK"> {
    this.quitCalls += 1
    this.closed = true
    for (const channel of [...this.subscribedChannels]) {
      await this.unsubscribe(channel)
    }
    return "OK"
  }

  disconnect(): void {
    this.disconnectCalls += 1
    this.closed = true
  }

  receive(channel: string, message: string): void {
    for (const listener of this.messageListeners) listener(channel, message)
  }

  emitError(err: Error): void {
    for (const listener of this.errorListeners) listener(err)
  }
}

const bus = new FakeRedisBus()
const createdClients: FakeRedisClient[] = []
let createSubscriberMode: "ok" | "unavailable" = "ok"

let authResult: { tenantId: string; userId: string } | Error

const deviceGate: { refusal: Response | null; purposes: string[]; suspendedAt: Date | null } = {
  refusal: null,
  purposes: [],
  suspendedAt: null,
}

async function authenticate(request: Request) {
  const header = request.headers.get("Authorization")
  if (!header || !header.startsWith("Bearer ") || header.length < 15) {
    throw new ApiError(401, "Missing or invalid authentication")
  }
  if (authResult instanceof Error) throw authResult
  return authResult
}

mock.module("#lib/server/auth.ts", () => ({ requireAuth: authenticate }))

mock.module("#lib/server/enrollment/definitive-refusal.ts", () => ({
  requireAgentAuth: (request: Request) => authenticate(request),
}))

mock.module("#lib/server/agent-caller.ts", () => ({
  findAgentCallerUser: async () => ({
    id: "u-1",
    email: "member@corp.example",
    displayName: "Member",
    suspendedAt: deviceGate.suspendedAt,
  }),
}))

mock.module("#lib/server/enrollment/request-gate.ts", () => ({
  enrollmentGate: async (_request: Request, purpose: string) => {
    deviceGate.purposes.push(purpose)
    return deviceGate.refusal
      ? { kind: "respond", response: deviceGate.refusal }
      : { kind: "continue", activation: null, userKey: null, responseHeaders: {} }
  },
}))

mock.module("#lib/server/api-utils.ts", () => ({
  apiErrorResponse: houseErrorResponse,
  ApiError,
  handleError: (e: unknown) => {
    const status = e instanceof ApiError ? e.status : 500
    return new Response(JSON.stringify({ error: e instanceof Error ? e.message : "error" }), {
      status,
      headers: { "content-type": "application/json" },
    })
  },
}))

mock.module("#lib/server/redis.ts", () => ({
  createSubscriber: async () => {
    if (createSubscriberMode === "unavailable") return null
    const client = bus.createClient()
    createdClients.push(client)
    return client
  },
}))

const { GET } = await import("./+server")

function makeRequest(signal?: AbortSignal, lastEventId?: string): Request {
  const headers: Record<string, string> = { Authorization: VALID_BEARER }
  if (lastEventId !== undefined) headers["Last-Event-ID"] = lastEventId
  return new Request("https://console.example/api/v1/device/events", { headers, signal })
}

async function waitFor(condition: () => boolean, timeoutMs = 1000): Promise<void> {
  const start = Date.now()
  while (!condition()) {
    if (Date.now() - start > timeoutMs) {
      throw new Error("waitFor: condition not met within timeout")
    }
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

function collectStream(response: Response) {
  const reader = response.body!.getReader()
  const decoder = new TextDecoder()
  let text = ""
  let stopped = false

  const pump = (async () => {
    try {
      while (!stopped) {
        const { done, value } = await reader.read()
        if (done) break
        text += decoder.decode(value, { stream: true })
      }
    } catch {}
  })()

  return {
    getText: () => text,
    disconnect: async () => {
      stopped = true
      await reader.cancel()
      await pump
    },
  }
}

describe("GET /api/v1/device/events", () => {
  beforeEach(() => {
    authResult = { tenantId: TENANT_A, userId: "agent-a" }
    createSubscriberMode = "ok"
    createdClients.length = 0
    deviceGate.refusal = null
    deviceGate.purposes = []
    deviceGate.suspendedAt = null
  })

  afterEach(async () => {
    for (const client of createdClients) {
      if (!client.closed) await client.quit()
    }
  })

  test("401 when no Authorization header is present", async () => {
    const req = new Request("https://console.example/api/v1/device/events")
    const res = await GET({ request: req } as never)
    expect(res.status).toBe(401)
  })

  test("input validation: a malformed Authorization header is rejected safely (401, no crash)", async () => {
    const req = new Request("https://console.example/api/v1/device/events", {
      headers: { Authorization: "Basic not-a-bearer-token" },
    })
    const res = await GET({ request: req } as never)
    expect(res.status).toBe(401)
    const body = (await res.json()) as { error: string }
    expect(body.error).not.toContain("undefined")
    expect(body.error).not.toContain("TypeError")
  })

  test("403 when the caller is authenticated but not permitted", async () => {
    authResult = new ApiError(403, "No tenant found for this identity provider directory")
    const res = await GET({ request: makeRequest() } as never)
    expect(res.status).toBe(403)
    expect(createdClients.length).toBe(0)
  })

  test("passes the device-caller gate with the config purpose", async () => {
    const res = await GET({ request: makeRequest() } as never)
    expect(res.status).toBe(200)
    expect(deviceGate.purposes).toEqual(["config"])
    await collectStream(res).disconnect()
  })

  test("returns the device gate's refusal and opens no subscription", async () => {
    deviceGate.refusal = Response.json({ code: "enrolled_device_required" }, { status: 403 })
    const res = await GET({ request: makeRequest() } as never)
    expect(res.status).toBe(403)
    expect(await res.json()).toEqual({ code: "enrolled_device_required" })
    expect(createdClients.length).toBe(0)
  })

  test("refuses a suspended caller with account_suspended and opens no subscription", async () => {
    deviceGate.suspendedAt = new Date("2026-10-05T00:00:00Z")
    const res = await GET({ request: makeRequest() } as never)
    expect(res.status).toBe(403)
    expect(createdClients.length).toBe(0)
    expect(deviceGate.purposes).toEqual([])
  })

  test("CSRF: the stream is a safe read and exports no state-changing handler", async () => {
    const routeModule = await import("./+server")
    expect(Object.keys(routeModule).sort()).toEqual(["GET"])
  })

  test("two concurrent connections on different channels do not see each other's events (IDOR negative control: foreign tenant)", async () => {
    authResult = { tenantId: TENANT_A, userId: "agent-a" }
    const resA = await GET({ request: makeRequest() } as never)

    authResult = { tenantId: FOREIGN_TENANT, userId: "agent-foreign" }
    const resB = await GET({ request: makeRequest() } as never)

    const collectorA = collectStream(resA)
    const collectorB = collectStream(resB)

    await waitFor(() => bus.subscriberCount(`config:changed:${TENANT_A}`) >= 1)
    await waitFor(() => bus.subscriberCount(`config:changed:${FOREIGN_TENANT}`) >= 1)

    bus.publish(`config:changed:${TENANT_A}`, changed("tenant-a-update"))
    bus.publish(`config:changed:${FOREIGN_TENANT}`, changed("foreign-tenant-update"))

    await waitFor(() => collectorA.getText().includes("tenant-a-update"))
    await waitFor(() => collectorB.getText().includes("foreign-tenant-update"))

    expect(collectorA.getText()).toContain("event: config.changed")
    expect(collectorA.getText()).toContain("tenant-a-update")
    expect(collectorA.getText()).not.toContain("foreign-tenant-update")

    expect(collectorB.getText()).toContain("event: config.changed")
    expect(collectorB.getText()).toContain("foreign-tenant-update")
    expect(collectorB.getText()).not.toContain("tenant-a-update")

    await collectorA.disconnect()
    await collectorB.disconnect()
  })

  test("one connection disconnecting does not stop delivery to the other", async () => {
    authResult = { tenantId: TENANT_A, userId: "agent-a" }
    const resA = await GET({ request: makeRequest() } as never)
    const resB = await GET({ request: makeRequest() } as never)

    const collectorA = collectStream(resA)
    const collectorB = collectStream(resB)

    await waitFor(() => bus.subscriberCount(`config:changed:${TENANT_A}`) >= 2)

    await collectorA.disconnect()

    bus.publish(`config:changed:${TENANT_A}`, changed("after-a-disconnected"))

    await waitFor(() => collectorB.getText().includes("after-a-disconnected"))
    expect(collectorB.getText()).toContain("after-a-disconnected")

    await collectorB.disconnect()
  })

  test("the per-connection subscriber is closed when the stream is cancelled", async () => {
    const res = await GET({ request: makeRequest() } as never)
    const collector = collectStream(res)

    await waitFor(() => createdClients.length >= 1)
    const client = createdClients[0]!
    await waitFor(() => bus.subscriberCount(`config:changed:${TENANT_A}`) >= 1)

    await collector.disconnect()

    expect(client.closed).toBe(true)
    expect(client.quitCalls).toBe(1)
    expect(bus.subscriberCount(`config:changed:${TENANT_A}`)).toBe(0)
  })

  test("the per-connection subscriber is closed when the client disconnects (abort signal)", async () => {
    const controller = new AbortController()
    const res = await GET({ request: makeRequest(controller.signal) } as never)
    collectStream(res)

    await waitFor(() => createdClients.length >= 1)
    const client = createdClients[0]!
    await waitFor(() => bus.subscriberCount(`config:changed:${TENANT_A}`) >= 1)

    controller.abort()

    await waitFor(() => client.closed)
    expect(client.closed).toBe(true)
    expect(bus.subscriberCount(`config:changed:${TENANT_A}`)).toBe(0)
  })

  test("the per-connection subscriber is closed when the underlying redis client errors", async () => {
    const res = await GET({ request: makeRequest() } as never)
    const collector = collectStream(res)

    await waitFor(() => createdClients.length >= 1)
    const client = createdClients[0]!
    await waitFor(() => bus.subscriberCount(`config:changed:${TENANT_A}`) >= 1)

    client.emitError(new Error("connection lost"))

    await waitFor(() => client.closed)
    expect(client.closed).toBe(true)
    expect(bus.subscriberCount(`config:changed:${TENANT_A}`)).toBe(0)

    await collector.disconnect()
  })

  test("reports stream.error and ends the stream when Redis is unavailable", async () => {
    createSubscriberMode = "unavailable"
    const res = await GET({ request: makeRequest() } as never)
    const text = await res.text()
    expect(text).toContain("event: stream.error")
    expect(text).toContain("events_unavailable")
    expect(text).not.toContain("event: error")
    expect(createdClients.length).toBe(0)
  })

  test("opens with one retry and numbers every config.changed frame", async () => {
    const res = await GET({ request: makeRequest() } as never)
    const collector = collectStream(res)
    await waitFor(() => bus.subscriberCount(`config:changed:${TENANT_A}`) >= 1)

    bus.publish(`config:changed:${TENANT_A}`, changed("policies"))
    bus.publish(`config:changed:${TENANT_A}`, changed("memory"))
    await waitFor(() => collector.getText().includes("memory"))

    const text = collector.getText()
    expect(text.startsWith("retry: 5000\n\n")).toBe(true)
    expect(text.match(/retry:/g)?.length).toBe(1)
    expect(text).toContain(
      'id: 1\nevent: config.changed\ndata: {"source":"policies","changedAt":"2023-11-14T22:13:20.000Z"}\n\n',
    )
    expect(text).toContain("id: 2\nevent: config.changed")
    await collector.disconnect()
  })

  test("input validation: a published payload outside the contract is never forwarded", async () => {
    const res = await GET({ request: makeRequest() } as never)
    const collector = collectStream(res)
    await waitFor(() => bus.subscriberCount(`config:changed:${TENANT_A}`) >= 1)

    bus.publish(`config:changed:${TENANT_A}`, JSON.stringify({ source: "raw", extra: "<script>" }))
    bus.publish(`config:changed:${TENANT_A}`, "not json")
    bus.publish(`config:changed:${TENANT_A}`, changed("valid"))
    await waitFor(() => collector.getText().includes("valid"))

    expect(collector.getText()).not.toContain("<script>")
    expect(collector.getText()).not.toContain("not json")
    expect(collector.getText()).toContain("id: 1\nevent: config.changed")
    await collector.disconnect()
  })

  test("a reconnect with Last-Event-ID is told to resync and ids continue", async () => {
    const res = await GET({ request: makeRequest(undefined, "41") } as never)
    const collector = collectStream(res)
    await waitFor(() => bus.subscriberCount(`config:changed:${TENANT_A}`) >= 1)
    bus.publish(`config:changed:${TENANT_A}`, changed("after-reconnect"))
    await waitFor(() => collector.getText().includes("after-reconnect"))

    const text = collector.getText()
    expect(text).toContain("id: 42\nevent: stream.resync_required\ndata: {}\n\n")
    expect(text).toContain("id: 43\nevent: config.changed")
    await collector.disconnect()
  })

  test("input validation: a malformed Last-Event-ID is ignored", async () => {
    const res = await GET({ request: makeRequest(undefined, "abc") } as never)
    const collector = collectStream(res)
    await waitFor(() => bus.subscriberCount(`config:changed:${TENANT_A}`) >= 1)
    expect(collector.getText()).not.toContain("stream.resync_required")
    await collector.disconnect()
  })

  test("a Redis failure mid-stream ends the stream with stream.error so the engine reconnects", async () => {
    const res = await GET({ request: makeRequest() } as never)
    const textPromise = res.text()
    await waitFor(() => createdClients.length >= 1)
    await waitFor(() => bus.subscriberCount(`config:changed:${TENANT_A}`) >= 1)
    createdClients[0]!.emitError(new Error("connection lost"))
    const text = await textPromise
    expect(text).toContain("event: stream.error")
  })
})
