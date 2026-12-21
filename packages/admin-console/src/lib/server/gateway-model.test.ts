import { describe, test, expect, mock } from "bun:test"

type CapturedOpts = {
  name: string
  baseURL: string
  headers: Record<string, string>
  fetch?: typeof fetch
}

const createCalls: CapturedOpts[] = []

mock.module("@ai-sdk/openai-compatible", () => ({
  createOpenAICompatible: (opts: CapturedOpts) => {
    createCalls.push(opts)
    return (modelId: string) => ({ modelId, baseURL: opts.baseURL })
  },
}))

const { assertingFetch, gatewayRoutePath, resolveGatewayModel } = await import("./gateway-model")

type Binding = { readonly method: string; readonly path: string }

function target(overrides: Partial<{ url: string; sessionId: string }> = {}) {
  const bindings: Binding[] = []
  return {
    bindings,
    gateway: {
      url: overrides.url ?? "https://gw.example/v1",
      serviceToken: "service-token",
      ...(overrides.sessionId === undefined ? {} : { sessionId: overrides.sessionId }),
      assert: async (binding: Binding) => {
        bindings.push(binding)
        return `assertion-${bindings.length}`
      },
    },
  }
}

type Sent = { url: string; init: RequestInit | undefined }

function recordingTransport(sent: Sent[]): typeof fetch {
  return async (input: RequestInfo | URL, init?: RequestInit) => {
    sent.push({ url: input instanceof Request ? input.url : String(input), init })
    return new Response("{}", { status: 200 })
  }
}

describe("resolveGatewayModel", () => {
  test("points the provider at the gateway with the console service credential, never an admin token", () => {
    resolveGatewayModel(target().gateway, "anthropic", "claude-x")
    const last = createCalls.at(-1)
    expect(last?.baseURL).toBe("https://gw.example/v1")
    expect(last?.headers.Authorization).toBe("Bearer service-token")
    expect(last?.headers["x-ellmgate-client"]).toMatch(/^console\/[A-Za-z0-9.+-]+; api=1; rev=1$/)
    expect(last?.headers["x-request-id"]).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    )
    expect(last?.headers["x-ellmgate-console-assertion"]).toBeUndefined()
  })

  test("sends the console session id so the gateway usage record carries it", () => {
    resolveGatewayModel(target({ sessionId: "c0ffee00-0000-4000-8000-000000000001" }).gateway, "openai", "gpt-5")
    expect(createCalls.at(-1)?.headers["x-ellmgate-session-id"]).toBe("c0ffee00-0000-4000-8000-000000000001")
    expect(createCalls.at(-1)?.headers["x-session-id"]).toBeUndefined()
  })

  test("never sends a session id that is not a UUID, since the gateway refuses one", () => {
    resolveGatewayModel(target({ sessionId: "assistant-session-1" }).gateway, "openai", "gpt-5")
    expect(createCalls.at(-1)?.headers["x-ellmgate-session-id"]).toBeUndefined()
  })

  test("drops a session id carrying header-injection characters", () => {
    resolveGatewayModel(target({ sessionId: "bad\r\nx-evil: 1" }).gateway, "openai", "gpt-5")
    expect(createCalls.at(-1)?.headers["x-ellmgate-session-id"]).toBeUndefined()
  })

  test("encodes provider and model as a single provider/model id", () => {
    const model = resolveGatewayModel(target().gateway, "openai", "gpt-5") as unknown as { modelId: string }
    expect(model.modelId).toBe("openai/gpt-5")
  })

  test("installs the asserting fetch so every gateway request carries its own assertion", () => {
    resolveGatewayModel(target().gateway, "openai", "gpt-5")
    expect(typeof createCalls.at(-1)?.fetch).toBe("function")
  })
})

describe("assertingFetch", () => {
  test("adds a fresh assertion bound to each request's method and gateway path, leaving the body untouched", async () => {
    const { gateway, bindings } = target()
    const sent: Sent[] = []
    const call = assertingFetch(gateway, recordingTransport(sent))
    const body = JSON.stringify({ model: "openai/gpt-5", messages: [] })
    await call("https://gw.example/v1/chat/completions", {
      method: "POST",
      headers: { Authorization: "Bearer service-token" },
      body,
    })
    await call("https://gw.example/v1/chat/completions", { method: "POST", body })
    expect(bindings).toEqual([
      { method: "POST", path: "/v1/chat/completions" },
      { method: "POST", path: "/v1/chat/completions" },
    ])
    expect(sent.map((entry) => new Headers(entry.init?.headers).get("x-ellmgate-console-assertion"))).toEqual([
      "assertion-1",
      "assertion-2",
    ])
    expect(new Headers(sent[0]?.init?.headers).get("authorization")).toBe("Bearer service-token")
    expect(sent.every((entry) => entry.init?.body === body)).toBe(true)
  })

  test("never sends an assertion to any origin other than the gateway", async () => {
    const { gateway, bindings } = target()
    const sent: Sent[] = []
    const call = assertingFetch(gateway, recordingTransport(sent))
    for (const url of [
      "https://evil.example/v1/chat/completions",
      "http://gw.example/v1/chat/completions",
      "https://gw.example:8443/v1/chat/completions",
    ]) {
      await expect(call(url, { method: "POST" })).rejects.toThrow()
    }
    expect(sent).toEqual([])
    expect(bindings).toEqual([])
  })

  test("refuses redirects even when the caller asks fetch to follow them", async () => {
    const sent: Sent[] = []
    await assertingFetch(target().gateway, recordingTransport(sent))("https://gw.example/v1/chat/completions", {
      method: "POST",
      redirect: "follow",
    })
    expect(sent[0]?.init?.redirect).toBe("error")
  })

  test("defaults the method to GET when the request names none", async () => {
    const { gateway, bindings } = target()
    await assertingFetch(gateway, recordingTransport([]))("https://gw.example/v1/models")
    expect(bindings).toEqual([{ method: "GET", path: "/v1/models" }])
  })
})

describe("gatewayRoutePath", () => {
  test("is the path the gateway routes, without any prefix in the public gateway URL", () => {
    expect(gatewayRoutePath(new URL("https://gw.example/v1/chat/completions"), "https://gw.example/v1")).toBe(
      "/v1/chat/completions",
    )
    expect(
      gatewayRoutePath(new URL("https://host.example/gateway/v1/chat/completions"), "https://host.example/gateway/v1"),
    ).toBe("/v1/chat/completions")
    expect(gatewayRoutePath(new URL("https://gw.example/v1/chat/completions"), "https://gw.example/v1/")).toBe(
      "/v1/chat/completions",
    )
  })

  test("is null for another origin or a path outside the gateway prefix", () => {
    expect(gatewayRoutePath(new URL("https://evil.example/v1/chat/completions"), "https://gw.example/v1")).toBeNull()
    expect(
      gatewayRoutePath(new URL("https://host.example/other/v1/chat/completions"), "https://host.example/gateway/v1"),
    ).toBeNull()
  })
})
