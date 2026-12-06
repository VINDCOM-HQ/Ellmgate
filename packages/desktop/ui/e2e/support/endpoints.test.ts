import { describe, expect, it } from "bun:test"
import { primaryModifier, resolveEndpoints } from "./endpoints"

describe("resolveEndpoints", () => {
  it("talks to the engine directly by default", () => {
    expect(resolveEndpoints({})).toEqual({
      engineUrl: "http://localhost:4096",
      browserEngineUrl: "http://localhost:4096",
      browserEngineLabel: "localhost:4096",
    })
  })

  it("honours an explicit engine host and port", () => {
    const endpoints = resolveEndpoints({ PLAYWRIGHT_SERVER_HOST: "10.0.0.5", PLAYWRIGHT_SERVER_PORT: "5000" })
    expect(endpoints.engineUrl).toBe("http://10.0.0.5:5000")
    expect(endpoints.browserEngineLabel).toBe("10.0.0.5:5000")
  })

  it("routes the browser through the dev server proxy when a prefix is set", () => {
    const endpoints = resolveEndpoints({ PLAYWRIGHT_ENGINE_PROXY_PREFIX: "/__engine", PLAYWRIGHT_PORT: "4444" })
    expect(endpoints.engineUrl).toBe("http://localhost:4096")
    expect(endpoints.browserEngineUrl).toBe("http://127.0.0.1:4444/__engine")
    expect(endpoints.browserEngineLabel).toBe("127.0.0.1:4444/__engine")
  })
})

describe("primaryModifier", () => {
  it("uses Meta on macOS and Control elsewhere", () => {
    expect(primaryModifier("darwin")).toBe("Meta")
    expect(primaryModifier("win32")).toBe("Control")
    expect(primaryModifier("linux")).toBe("Control")
  })
})
