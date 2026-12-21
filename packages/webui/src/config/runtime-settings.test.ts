import { describe, expect, it } from "bun:test"
import { WebuiSettings } from "./runtime-settings"

const BUILD = { VITE_ELLMGATE_GATEWAY_URL: "http://127.0.0.1:8787", VITE_ELLMGATE_WEBUI_APP_NAME: "Dev WebUI" }

describe("WebuiSettings.read", () => {
  it("reads the container's runtime config when the page loaded one", () => {
    const sources = { runtime: { VITE_ELLMGATE_GATEWAY_URL: "https://gateway.corp.example" }, build: BUILD }
    expect(WebuiSettings.read("VITE_ELLMGATE_GATEWAY_URL", sources)).toBe("https://gateway.corp.example")
  })

  it("never falls back to a build value once a runtime config is present", () => {
    const sources = { runtime: { VITE_ELLMGATE_GATEWAY_URL: "https://gateway.corp.example" }, build: BUILD }
    expect(WebuiSettings.read("VITE_ELLMGATE_WEBUI_APP_NAME", sources)).toBeUndefined()
  })

  it("uses the development environment when no runtime config was loaded", () => {
    expect(WebuiSettings.read("VITE_ELLMGATE_GATEWAY_URL", { runtime: undefined, build: BUILD })).toBe(
      "http://127.0.0.1:8787",
    )
  })

  it("ignores a runtime value that is not a string", () => {
    const sources = { runtime: { VITE_ELLMGATE_GATEWAY_URL: 42 as unknown as string }, build: {} }
    expect(WebuiSettings.read("VITE_ELLMGATE_GATEWAY_URL", sources)).toBeUndefined()
  })
})

describe("WebuiSettings.runtimeFrom", () => {
  it("accepts a plain object of strings from the global the runtime config script sets", () => {
    const scope = { [WebuiSettings.GLOBAL]: { VITE_ELLMGATE_SSO_PROVIDER: "entra" } }
    expect(WebuiSettings.runtimeFrom(scope)).toEqual({ VITE_ELLMGATE_SSO_PROVIDER: "entra" })
  })

  it("treats a missing or malformed global as no runtime config", () => {
    expect(WebuiSettings.runtimeFrom({})).toBeUndefined()
    expect(WebuiSettings.runtimeFrom({ [WebuiSettings.GLOBAL]: "x" })).toBeUndefined()
    expect(WebuiSettings.runtimeFrom({ [WebuiSettings.GLOBAL]: null })).toBeUndefined()
  })
})

describe("WebuiSettings.KEYS", () => {
  it("lists every setting the WebUI reads, each once", () => {
    expect(new Set(WebuiSettings.KEYS).size).toBe(WebuiSettings.KEYS.length)
    expect(WebuiSettings.KEYS).toContain("VITE_ELLMGATE_GATEWAY_URL")
    expect(WebuiSettings.KEYS).toContain("VITE_ELLMGATE_REDIRECT_URI")
    expect(WebuiSettings.KEYS).toContain("VITE_ELLMGATE_WEBUI_USE_ADMIN_MODEL")
  })
})

describe("development loopback transport", () => {
  it("never enables plaintext in production or falls back to build flags under runtime settings", () => {
    const build = { VITE_ELLMGATE_ALLOW_LOCAL_HTTP: "true" }
    expect(WebuiSettings.allowsLoopbackHttp({ runtime: {}, build })).toBe(false)
    expect(WebuiSettings.allowsLoopbackHttp({ runtime: undefined, build })).toBe(import.meta.env.DEV === true)
    expect(WebuiSettings.allowsLoopbackHttp({ runtime: build, build: {} })).toBe(import.meta.env.DEV === true)
    expect(WebuiSettings.allowsLoopbackHttp({ runtime: { VITE_ELLMGATE_ALLOW_LOCAL_HTTP: "1" }, build })).toBe(false)
  })
})
