import { describe, expect, it } from "bun:test"
import { enqueueDeepLinks, type DeepLinkHost } from "../src/shell/deep-link-queue"
import { routeSecureRequests, targetUrlOf } from "../src/shell/https-transport"
import { menuCommandBridge } from "../src/shell/menu-bridge"
import { isStreamTeardownNoise } from "../src/shell/stream-teardown"
import { holdsZoomModifier, zoomAfterKey } from "../src/shell/zoom-keys"

function labelledFetch(label: string, calls: string[]): typeof globalThis.fetch {
  const fake = async (input: RequestInfo | URL) => {
    calls.push(`${label}:${targetUrlOf(input)}`)
    return new Response(label)
  }
  return Object.assign(fake, { preconnect: globalThis.fetch.preconnect })
}

describe("https transport routing", () => {
  it("sends HTTPS through the secure transport and HTTP loopback natively", async () => {
    const calls: string[] = []
    const routed = routeSecureRequests(labelledFetch("native", calls), labelledFetch("secure", calls))
    await routed("https://example.test/a")
    await routed(new URL("http://127.0.0.1:4096/b"))
    await routed(new Request("https://example.test/c"))
    expect(calls).toEqual([
      "secure:https://example.test/a",
      "native:http://127.0.0.1:4096/b",
      "secure:https://example.test/c",
    ])
  })

  it("keeps packaged Desktop assets on the native webview transport", async () => {
    const calls: string[] = []
    const routed = routeSecureRequests(labelledFetch("native", calls), labelledFetch("secure", calls))
    await routed("http://tauri.localhost/assets/fixture.json")
    await routed("/assets/fixture.json")
    expect(calls).toEqual(["native:http://tauri.localhost/assets/fixture.json", "native:/assets/fixture.json"])
  })
})

describe("stream teardown noise", () => {
  it("recognises cancelled-stream messages in strings and errors", () => {
    expect(isStreamTeardownNoise("Request cancelled")).toBe(true)
    expect(isStreamTeardownNoise(new Error("resource id 42 not found"))).toBe(true)
    expect(isStreamTeardownNoise(new Error("body has been dropped"))).toBe(true)
  })

  it("treats a bare object without stack or message as noise", () => {
    expect(isStreamTeardownNoise({})).toBe(true)
    expect(isStreamTeardownNoise({ message: "real failure" })).toBe(false)
  })

  it("keeps genuine failures visible", () => {
    expect(isStreamTeardownNoise(new Error("boom"))).toBe(false)
    expect(isStreamTeardownNoise("network down")).toBe(false)
    expect(isStreamTeardownNoise(null)).toBe(false)
    expect(isStreamTeardownNoise(7)).toBe(false)
  })
})

describe("deep link queue", () => {
  it("appends to pending links without dropping other bridge fields", () => {
    const host: { __ELLMGATE__?: { deepLinks?: string[]; serverPassword?: string } } = {
      __ELLMGATE__: { serverPassword: "x", deepLinks: ["ellmgate://a"] },
    }
    enqueueDeepLinks(host, ["ellmgate://b"])
    expect(host.__ELLMGATE__).toEqual({ serverPassword: "x", deepLinks: ["ellmgate://a", "ellmgate://b"] })
  })

  it("creates the bridge when absent", () => {
    const host: DeepLinkHost = {}
    enqueueDeepLinks(host, ["ellmgate://c"])
    expect(host.__ELLMGATE__?.deepLinks).toEqual(["ellmgate://c"])
  })
})

describe("zoom keys", () => {
  it("uses Cmd on macOS and Ctrl elsewhere", () => {
    expect(holdsZoomModifier({ key: "=", metaKey: true, ctrlKey: false }, true)).toBe(true)
    expect(holdsZoomModifier({ key: "=", metaKey: true, ctrlKey: false }, false)).toBe(false)
    expect(holdsZoomModifier({ key: "=", metaKey: false, ctrlKey: true }, false)).toBe(true)
  })

  it("steps, resets and clamps the zoom level", () => {
    expect(zoomAfterKey("=", 1)).toBeCloseTo(1.2)
    expect(zoomAfterKey("+", 1)).toBeCloseTo(1.2)
    expect(zoomAfterKey("-", 1)).toBeCloseTo(0.8)
    expect(zoomAfterKey("0", 3)).toBe(1)
    expect(zoomAfterKey("-", 0.2)).toBe(0.2)
    expect(zoomAfterKey("=", 10)).toBe(10)
    expect(zoomAfterKey("x", 1.4)).toBe(1.4)
  })
})

describe("menu command bridge", () => {
  it("ignores commands until a handler attaches, then forwards them", () => {
    const seen: string[] = []
    const bridge = menuCommandBridge()
    bridge.dispatch("chat:start")
    bridge.attach((id) => seen.push(id))
    bridge.dispatch("layout:sidebar")
    expect(seen).toEqual(["layout:sidebar"])
  })
})
