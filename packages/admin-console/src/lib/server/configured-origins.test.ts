import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import { configuredAdditionalOrigins, parseConfiguredOrigin } from "#lib/server/configured-origins.ts"

const ORIGINAL_NODE_ENV = process.env.NODE_ENV
const ORIGINAL_ADDITIONAL = process.env.ADDITIONAL_CORS_ORIGINS

function restore(name: "NODE_ENV" | "ADDITIONAL_CORS_ORIGINS", value: string | undefined): void {
  if (value === undefined) delete process.env[name]
  else process.env[name] = value
}

describe("parseConfiguredOrigin", () => {
  beforeEach(() => {
    process.env.NODE_ENV = "production"
  })

  afterEach(() => {
    restore("NODE_ENV", ORIGINAL_NODE_ENV)
  })

  it("accepts an https origin and normalises it to scheme, host and port", () => {
    expect(parseConfiguredOrigin("https://console.corp.example")).toBe("https://console.corp.example")
    expect(parseConfiguredOrigin("https://console.corp.example/")).toBe("https://console.corp.example")
    expect(parseConfiguredOrigin("https://Console.Corp.Example:8443/path")).toBe("https://console.corp.example:8443")
  })

  it("never yields the opaque origin string for non-http schemes", () => {
    for (const entry of ["tauri://localhost", "vscode-webview://abc123", "app://bundle", "file:///etc/passwd"]) {
      expect(parseConfiguredOrigin(entry)).toBeNull()
    }
  })

  it("rejects the literal null, wildcards and non-URL strings", () => {
    for (const entry of ["null", "NULL", "*", "not a url", "", "javascript:alert(1)", "data:text/html,x"]) {
      expect(parseConfiguredOrigin(entry)).toBeNull()
    }
  })

  it("rejects plain http outside development", () => {
    expect(parseConfiguredOrigin("http://console.corp.example")).toBeNull()
    process.env.NODE_ENV = "test"
    expect(parseConfiguredOrigin("http://console.corp.example")).toBeNull()
  })

  it("allows plain http only in development", () => {
    process.env.NODE_ENV = "development"
    expect(parseConfiguredOrigin("http://localhost:4455")).toBe("http://localhost:4455")
  })
})

describe("configuredAdditionalOrigins", () => {
  afterEach(() => {
    restore("NODE_ENV", ORIGINAL_NODE_ENV)
    restore("ADDITIONAL_CORS_ORIGINS", ORIGINAL_ADDITIONAL)
  })

  it("returns only validated, normalised entries from ADDITIONAL_CORS_ORIGINS", () => {
    process.env.NODE_ENV = "production"
    process.env.ADDITIONAL_CORS_ORIGINS =
      " https://a.corp.example/ ,null,tauri://localhost,vscode-webview://x,app://y,http://b.corp.example,*,https://c.corp.example:9443"
    expect(configuredAdditionalOrigins()).toEqual(["https://a.corp.example", "https://c.corp.example:9443"])
  })

  it("is empty when the variable is unset", () => {
    delete process.env.ADDITIONAL_CORS_ORIGINS
    expect(configuredAdditionalOrigins()).toEqual([])
  })
})
