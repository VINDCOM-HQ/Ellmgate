import { afterAll, beforeEach, describe, expect, it } from "bun:test"
import { clearEnrollmentConfig, loadEnrollmentConfig, storeEnrollmentConfig } from "./enterprise-tokens-enrollment"

const KEY = "ellmgate:enterprise:enrollment"
const stored = new Map<string, string>()
const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage")

Object.defineProperty(globalThis, "localStorage", {
  value: {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => void stored.set(key, value),
    removeItem: (key: string) => void stored.delete(key),
  },
  configurable: true,
  writable: true,
})

afterAll(() => {
  if (original) Object.defineProperty(globalThis, "localStorage", original)
  else Reflect.deleteProperty(globalThis, "localStorage")
})

const VALID = {
  tenantId: "tenant-1",
  clientId: "webui-client",
  adminConsoleUrl: "https://console.corp.example",
  scopes: "openid profile email",
  discoveryUrl: "https://idp.corp.example/.well-known/openid-configuration",
  idpType: "okta",
}

describe("enrolment config in local storage", () => {
  beforeEach(() => stored.clear())

  it("round-trips a stored enrolment", () => {
    storeEnrollmentConfig(VALID)
    expect(loadEnrollmentConfig()).toEqual(VALID)
  })

  it("keeps an optional redirect URI", () => {
    storeEnrollmentConfig({ ...VALID, redirectUri: "https://webui.corp.example/auth/callback" })
    expect(loadEnrollmentConfig()?.redirectUri).toBe("https://webui.corp.example/auth/callback")
  })

  it.each([
    ["not json", "{"],
    ["a JSON string", JSON.stringify("hello")],
    ["null", "null"],
    ["an array", JSON.stringify([VALID])],
    ["a missing client id", JSON.stringify({ ...VALID, clientId: undefined })],
    ["a numeric client id", JSON.stringify({ ...VALID, clientId: 42 })],
    ["an object console URL", JSON.stringify({ ...VALID, adminConsoleUrl: { href: "https://x" } })],
    ["an oversized value", JSON.stringify({ ...VALID, scopes: "x".repeat(10_000) })],
    ["an unknown field", JSON.stringify({ ...VALID, injected: "<script>" })],
  ])("treats %s as absent", (_label, raw) => {
    stored.set(KEY, raw)
    expect(loadEnrollmentConfig()).toBeNull()
  })

  it("clears the enrolment", () => {
    storeEnrollmentConfig(VALID)
    clearEnrollmentConfig()
    expect(loadEnrollmentConfig()).toBeNull()
  })
})
