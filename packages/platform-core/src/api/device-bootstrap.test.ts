import { afterEach, describe, expect, it, spyOn } from "bun:test"
import { DeviceBootstrapUnreachableError, requestDeviceBootstrap } from "./device-bootstrap"

function scriptFetch(replies: Response[]) {
  const calls: Array<{ url: string; init?: RequestInit }> = []
  const spy = spyOn(globalThis, "fetch").mockImplementation((async (
    input: string | URL | Request,
    init?: RequestInit,
  ) => {
    calls.push({ url: String(input), init })
    return replies[Math.min(calls.length - 1, replies.length - 1)]!
  }) as typeof fetch)
  return { calls, spy }
}

let spies: Array<{ mockRestore: () => void }> = []
afterEach(() => {
  for (const spy of spies) spy.mockRestore()
  spies = []
})

function script(replies: Response[]) {
  const scripted = scriptFetch(replies)
  spies = [...spies, scripted.spy]
  return scripted.calls
}

function failFetch(error: Error): void {
  const failing = Object.assign(
    async (): Promise<Response> => {
      throw error
    },
    { preconnect: globalThis.fetch.preconnect },
  )
  const spy = spyOn(globalThis, "fetch").mockImplementation(failing)
  spies = [...spies, spy]
}

async function okResponse(outcome: Awaited<ReturnType<typeof requestDeviceBootstrap>>): Promise<Response> {
  if (outcome.kind !== "ok") throw new Error("expected an accepted bootstrap")
  return outcome.response
}

describe("requestDeviceBootstrap", () => {
  it("sends one POST with the bearer and nonce and no body", async () => {
    const calls = script([new Response("{}", { status: 200 })])
    const outcome = await requestDeviceBootstrap({
      adminConsoleUrl: "https://console.test/",
      token: "access-token",
      nonce: "n-1",
    })
    expect((await okResponse(outcome)).status).toBe(200)
    expect(calls).toHaveLength(1)
    expect(calls[0]!.url).toBe("https://console.test/api/v1/device/bootstrap")
    const headers = new Headers(calls[0]!.init?.headers)
    expect(calls[0]!.init?.method).toBe("POST")
    expect(calls[0]!.init?.body).toBeUndefined()
    expect(headers.get("authorization")).toBe("Bearer access-token")
    expect(headers.get("x-ellmgate-config-nonce")).toBe("n-1")
    expect(headers.get("x-ellmgate-client")).toMatch(/^webui\/[^;]+; api=1; rev=\d+$/)
    expect(headers.get("x-request-id")).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
  })

  it("returns a house refusal as a typed refusal with its closed code", async () => {
    const envelope = { error: { code: "enrolled_device_required", message: "internal detail", status: 403 } }
    script([Response.json(envelope, { status: 403 })])
    const outcome = await requestDeviceBootstrap({ adminConsoleUrl: "https://console.test", token: "t" })
    expect(outcome).toEqual({ kind: "refused", status: 403, code: "enrolled_device_required" })
    expect(JSON.stringify(outcome)).not.toContain("internal detail")
  })

  it("names the code of a rate-limit envelope", async () => {
    const envelope = { error: { code: "rate_limited", message: "Too many requests", status: 429 } }
    script([Response.json(envelope, { status: 429 })])
    const outcome = await requestDeviceBootstrap({ adminConsoleUrl: "https://console.test", token: "t" })
    expect(outcome).toEqual({ kind: "refused", status: 429, code: "rate_limited" })
  })

  it("drops a code outside the closed vocabulary", async () => {
    const envelope = { error: { code: "ada_at_corp_example", message: "x", status: 403 } }
    script([Response.json(envelope, { status: 403 })])
    const outcome = await requestDeviceBootstrap({ adminConsoleUrl: "https://console.test", token: "t" })
    expect(outcome).toEqual({ kind: "refused", status: 403, code: null })
  })

  it("reads a closed code from the error-code header when the body is not an envelope", async () => {
    script([new Response("<html>", { status: 403, headers: { "x-ellmgate-error-code": "account_suspended" } })])
    const outcome = await requestDeviceBootstrap({ adminConsoleUrl: "https://console.test", token: "t" })
    expect(outcome).toEqual({ kind: "refused", status: 403, code: "account_suspended" })
  })

  it("keeps the status of a refusal without an envelope and never echoes the body", async () => {
    script([new Response("secret detail", { status: 401 })])
    const outcome = await requestDeviceBootstrap({ adminConsoleUrl: "https://console.test", token: "t" })
    expect(outcome).toEqual({ kind: "refused", status: 401, code: null })
    expect(JSON.stringify(outcome)).not.toContain("secret detail")
  })

  it("never retries the POST, even on 503", async () => {
    const calls = script([new Response("", { status: 503 }), new Response("{}", { status: 200 })])
    const outcome = await requestDeviceBootstrap({ adminConsoleUrl: "https://console.test", token: "t" })
    expect(outcome).toEqual({ kind: "refused", status: 503, code: null })
    expect(calls).toHaveLength(1)
  })

  it("throws a typed unreachable error when the request never completes", async () => {
    failFetch(new TypeError("Failed to fetch"))
    const outcome = requestDeviceBootstrap({ adminConsoleUrl: "https://console.test", token: "t" })
    await expect(outcome).rejects.toBeInstanceOf(DeviceBootstrapUnreachableError)
    await expect(outcome).rejects.toThrow("Bootstrap failed: network error")
  })

  it("names a timeout as such", async () => {
    failFetch(new DOMException("timed out", "TimeoutError"))
    const error = await requestDeviceBootstrap({ adminConsoleUrl: "https://console.test", token: "t" }).catch(
      (caught: unknown) => caught,
    )
    expect(error).toBeInstanceOf(DeviceBootstrapUnreachableError)
    expect(error instanceof DeviceBootstrapUnreachableError ? error.reason : null).toBe("timeout")
  })
})
