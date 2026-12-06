import { describe, expect, test } from "bun:test"
import { pickServerUrl } from "./app-server-url"

const origin = "http://127.0.0.1:3333"

describe("pickServerUrl", () => {
  test("prefers the url the host requested, then the explicit url", () => {
    expect(pickServerUrl({ requested: "r", origin, env: { explicitUrl: "e" } })).toBe("r")
    expect(pickServerUrl({ origin, env: { explicitUrl: "e" } })).toBe("e")
  })

  test("uses the engine proxy prefix or the local engine when nothing is requested", () => {
    expect(pickServerUrl({ origin, env: { proxyPrefix: "/engine" } })).toBe(`${origin}/engine`)
    expect(pickServerUrl({ origin, env: {} })).toBe("http://localhost:4096")
    expect(pickServerUrl({ origin, env: { host: "10.0.0.2", port: "5000" } })).toBe("http://10.0.0.2:5000")
  })

  test("never falls back to the page origin", () => {
    expect(pickServerUrl({ origin, env: {} })).not.toBe(origin)
  })
})
