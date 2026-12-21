import { describe, expect, it } from "bun:test"
import {
  createGatewayReadyProbe,
  gatewayReadyUrl,
  isGatewayReadyReply,
  type GatewayReadyFetch,
} from "./gateway-ready.ts"

type Call = { readonly url: string; readonly init: RequestInit }

function readyReply(): Response {
  return new Response(JSON.stringify({ status: "ok" }), { status: 200 })
}

function harness(reply: (call: Call) => Promise<Response>, gatewayUrl = "https://gateway.internal:8787") {
  const calls: Call[] = []
  const clock = { now: 1_000 }
  const fetchImpl: GatewayReadyFetch = (url, init) => {
    const call = { url, init }
    calls.push(call)
    return reply(call)
  }
  const probe = createGatewayReadyProbe({
    gatewayUrl: () => gatewayUrl,
    fetchImpl,
    now: () => clock.now,
    timeoutMs: 50,
    cacheMs: 5_000,
  })
  return { calls, clock, probe }
}

describe("gatewayReadyUrl", () => {
  it("appends /ready to GATEWAY_URL, keeping a path prefix like the other gateway calls", () => {
    expect(gatewayReadyUrl("http://gateway:8787")).toBe("http://gateway:8787/ready")
    expect(gatewayReadyUrl("http://gateway:8787/")).toBe("http://gateway:8787/ready")
    expect(gatewayReadyUrl("https://edge.example.com/gateway/")).toBe("https://edge.example.com/gateway/ready")
    expect(gatewayReadyUrl("  https://gateway.example.com ")).toBe("https://gateway.example.com/ready")
  })

  it("refuses an empty, malformed, non-http or credential-bearing address", () => {
    expect(gatewayReadyUrl(undefined)).toBeNull()
    expect(gatewayReadyUrl("")).toBeNull()
    expect(gatewayReadyUrl("not a url")).toBeNull()
    expect(gatewayReadyUrl("file:///etc/passwd")).toBeNull()
    const withCredentials = new URL("https://gateway.example.com")
    withCredentials.username = "user"
    withCredentials.password = "placeholder"
    expect(gatewayReadyUrl(withCredentials.toString())).toBeNull()
    expect(gatewayReadyUrl("https://gateway.example.com/?next=1")).toBeNull()
    expect(gatewayReadyUrl("https://gateway.example.com/#frag")).toBeNull()
  })
})

describe("isGatewayReadyReply", () => {
  it("treats only HTTP 200 with status ok as ready", () => {
    expect(isGatewayReadyReply(200, { status: "ok" })).toBe(true)
    expect(isGatewayReadyReply(200, { status: "unavailable" })).toBe(false)
    expect(isGatewayReadyReply(503, { status: "ok" })).toBe(false)
    expect(isGatewayReadyReply(200, null)).toBe(false)
    expect(isGatewayReadyReply(200, "ok")).toBe(false)
    expect(isGatewayReadyReply(200, { status: ["ok"] })).toBe(false)
  })
})

describe("createGatewayReadyProbe", () => {
  it("is ready when the gateway answers ok, refusing redirects and bounding the wait", async () => {
    const { calls, probe } = harness(async () => readyReply())
    expect(await probe.probe()).toBe(true)
    expect(calls).toHaveLength(1)
    expect(calls[0]?.url).toBe("https://gateway.internal:8787/ready")
    expect(calls[0]?.init.redirect).toBe("error")
    expect(calls[0]?.init.method).toBe("GET")
    expect(calls[0]?.init.signal).toBeInstanceOf(AbortSignal)
  })

  it("is not ready on a 503, an unexpected body or a refused connection", async () => {
    const unavailable = harness(async () => new Response(JSON.stringify({ status: "unavailable" }), { status: 503 }))
    expect(await unavailable.probe.probe()).toBe(false)
    const wrongBody = harness(async () => new Response("<html>proxy</html>", { status: 200 }))
    expect(await wrongBody.probe.probe()).toBe(false)
    const refused = harness(async () => {
      throw new TypeError("connect ECONNREFUSED")
    })
    expect(await refused.probe.probe()).toBe(false)
  })

  it("is not ready, without a request, when GATEWAY_URL is unset", async () => {
    const { calls, probe } = harness(async () => readyReply(), "")
    expect(await probe.probe()).toBe(false)
    expect(calls).toHaveLength(0)
  })

  it("answers from the cache inside the window and asks again once it expires", async () => {
    const state = { up: true }
    const { calls, clock, probe } = harness(async () => (state.up ? readyReply() : new Response(null, { status: 503 })))
    expect(await probe.probe()).toBe(true)
    state.up = false
    clock.now += 4_999
    expect(await probe.probe()).toBe(true)
    expect(calls).toHaveLength(1)
    clock.now += 1
    expect(await probe.probe()).toBe(false)
    expect(calls).toHaveLength(2)
  })

  it("shares one request between concurrent callers", async () => {
    const pending: { release: () => void } = { release: () => undefined }
    const { calls, probe } = harness(
      () =>
        new Promise<Response>((resolve) => {
          pending.release = () => resolve(readyReply())
        }),
    )
    const first = probe.probe()
    const second = probe.probe()
    await Promise.resolve()
    pending.release()
    expect(await Promise.all([first, second])).toEqual([true, true])
    expect(calls).toHaveLength(1)
  })

  it("gives up when the gateway does not answer in time", async () => {
    const { probe } = harness(
      ({ init }) =>
        new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener("abort", () => reject(init.signal?.reason))
        }),
    )
    expect(await probe.probe()).toBe(false)
  })

  it("forgets the cached answer on reset", async () => {
    const { calls, probe } = harness(async () => readyReply())
    await probe.probe()
    probe.reset()
    await probe.probe()
    expect(calls).toHaveLength(2)
  })
})
