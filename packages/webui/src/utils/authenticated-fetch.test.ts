import { afterEach, describe, expect, it } from "bun:test"
import type { EnterpriseConfigContextValue } from "@/context/enterprise-config"
import { authenticatedFetchWith, createAuthenticatedFetch } from "./authenticated-fetch"

const GATEWAY = "https://gateway.corp.example"
const PAGE = "https://webui.corp.example/chat"
const TOKEN = "access.token.value"

type Sent = { readonly url: string; readonly headers: Headers; readonly redirect?: RequestRedirect }

function harness(bearer: string | null = TOKEN) {
  const sent: Sent[] = []
  const base = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input)
    sent.push({ url, headers: new Headers(init?.headers), redirect: init?.redirect })
    return new Response("{}", { status: 200 })
  }) as typeof fetch
  const authed = authenticatedFetchWith({
    base,
    bearer: () => bearer,
    gatewayUrl: () => GATEWAY,
    pageHref: () => PAGE,
    prove: async () => "proof",
  })
  return { authed, sent }
}

describe("authenticatedFetchWith", () => {
  it("attaches the bearer and device proof to gateway requests", async () => {
    const { authed, sent } = harness()
    await authed(`${GATEWAY}/api/v1/sessions`, { method: "GET" })
    expect(sent[0]?.headers.get("authorization")).toBe(`Bearer ${TOKEN}`)
    expect(sent[0]?.headers.get("x-ellmgate-device-proof")).toBe("proof")
  })

  it("refuses to follow redirects for Gateway requests even when the caller opts in", async () => {
    const { authed, sent } = harness()
    await authed(`${GATEWAY}/api/v1/sessions`, { redirect: "follow" })
    await authed(new Request(`${GATEWAY}/api/v1/sessions`, { redirect: "follow" }))
    expect(sent.map((request) => request.redirect)).toEqual(["error", "error"])
  })

  it.each([
    ["https://idp.corp.example/token"],
    ["https://console.corp.example/api/v1/device/bootstrap"],
    ["https://gateway.corp.example.evil.example/api/v1/sessions"],
    ["http://gateway.corp.example/api/v1/sessions"],
    ["/relative/path"],
  ])("never attaches credentials to the non-gateway URL %p", async (url) => {
    const { authed, sent } = harness()
    await authed(url, { method: "POST", headers: { Authorization: "Bearer caller-supplied" } })
    expect(sent[0]?.headers.get("authorization")).toBeNull()
    expect(sent[0]?.headers.get("x-ellmgate-device-proof")).toBeNull()
  })

  it("never attaches credentials to a non-gateway Request object", async () => {
    const { authed, sent } = harness()
    await authed(new Request("https://elsewhere.example/x"))
    expect(sent[0]?.headers.get("authorization")).toBeNull()
  })

  it("sends a gateway request without credentials when no bearer is held", async () => {
    const { authed, sent } = harness(null)
    await authed(`${GATEWAY}/api/v1/models`)
    expect(sent[0]?.headers.get("authorization")).toBeNull()
  })
})

describe("createAuthenticatedFetch keeps fetch bound to the global object", () => {
  const realFetch = globalThis.fetch
  const enterprise = {
    state: { tokens: { accessToken: "access", refreshToken: "", expiresAt: 0 } },
  } as unknown as EnterpriseConfigContextValue

  function windowLikeFetch(calls: string[]): typeof fetch {
    return async function strictFetch(this: unknown, input: RequestInfo | URL) {
      if (this !== globalThis && this !== undefined) throw new TypeError("Illegal invocation")
      calls.push(String(input))
      return new Response("{}", { status: 200 })
    } as typeof fetch
  }

  afterEach(() => {
    globalThis.fetch = realFetch
  })

  it("calls the browser fetch with the global object as this when signed in", async () => {
    const calls: string[] = []
    globalThis.fetch = windowLikeFetch(calls)
    const authed = createAuthenticatedFetch(enterprise)
    const response = await authed("https://elsewhere.example/x")
    expect(response.status).toBe(200)
    expect(calls).toEqual(["https://elsewhere.example/x"])
  })

  it("returns a fetch that still works when stored on an object and called as a method", async () => {
    const calls: string[] = []
    globalThis.fetch = windowLikeFetch(calls)
    const holders = [{ run: createAuthenticatedFetch(enterprise) }, { run: createAuthenticatedFetch(undefined) }]
    for (const holder of holders) await holder.run("https://elsewhere.example/y")
    expect(calls).toEqual(["https://elsewhere.example/y", "https://elsewhere.example/y"])
  })

  it("never calls an unbound base as a method of its dependencies", async () => {
    const calls: string[] = []
    const authed = authenticatedFetchWith({
      base: windowLikeFetch(calls),
      bearer: () => null,
      gatewayUrl: () => GATEWAY,
      pageHref: () => PAGE,
    })
    await authed("https://elsewhere.example/z")
    expect(calls).toEqual(["https://elsewhere.example/z"])
  })
})
