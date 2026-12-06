import { describe, expect, test, beforeEach, afterEach, spyOn } from "bun:test"
import { verifyHeartbeatPayload, HEARTBEAT_HMAC_HEADER } from "@vindcom/platform-core/security/heartbeat-integrity"
import { UrlValidation } from "@vindcom/platform-core/security/url-validation"
import {
  ActivationContractError,
  ActivationHttpError,
  activateActivationLicenseKey,
  activateCommunityLicense,
  assertActivationServerUrlAllowed,
  deactivateActivationLicense,
  fetchActivationLicenseStatus,
  ActivationTransportError,
  classifyActivationTransport,
  ELLMGATE_ACTIVATION_SERVER_URL,
  resolveActivationServerUrl,
  selfRegisterActivationTenant,
  submitEnterpriseLicenseRequest,
  verifyActivationLicenseKey,
} from "./activation-client"
import { postActivationHeartbeat } from "./activation-heartbeat-client"
import { activationFixtureData, activationFixtureResponse } from "./activation-contract-fixtures/read-fixture"

describe("resolveActivationServerUrl", () => {
  let savedUrl: string | undefined

  beforeEach(() => {
    savedUrl = process.env.ACTIVATION_SERVER_URL
  })

  afterEach(() => {
    if (savedUrl === undefined) {
      delete process.env.ACTIVATION_SERVER_URL
    } else {
      process.env.ACTIVATION_SERVER_URL = savedUrl
    }
  })

  function withNodeEnv(nodeEnv: string | undefined, run: () => void): void {
    const savedNodeEnv = process.env.NODE_ENV
    if (nodeEnv === undefined) delete process.env.NODE_ENV
    else process.env.NODE_ENV = nodeEnv
    try {
      run()
    } finally {
      process.env.NODE_ENV = savedNodeEnv
    }
  }

  test("a test build without an override calls no activation server", () => {
    withNodeEnv("test", () => {
      delete process.env.ACTIVATION_SERVER_URL
      expect(resolveActivationServerUrl()).toBeNull()
    })
  })

  test("a development build uses VINDCOM's activation service with nothing set", () => {
    withNodeEnv("development", () => {
      delete process.env.ACTIVATION_SERVER_URL
      expect(resolveActivationServerUrl()).toBe(ELLMGATE_ACTIVATION_SERVER_URL)
    })
  })

  test("a build with no NODE_ENV uses VINDCOM's activation service with nothing set", () => {
    withNodeEnv(undefined, () => {
      delete process.env.ACTIVATION_SERVER_URL
      expect(resolveActivationServerUrl()).toBe(ELLMGATE_ACTIVATION_SERVER_URL)
    })
  })

  test("a development build treats a blank override as unset", () => {
    withNodeEnv("development", () => {
      process.env.ACTIVATION_SERVER_URL = "   "
      expect(resolveActivationServerUrl()).toBe(ELLMGATE_ACTIVATION_SERVER_URL)
    })
  })

  test("a development build still honours a local override", () => {
    withNodeEnv("development", () => {
      process.env.ACTIVATION_SERVER_URL = "http://localhost:5100/"
      expect(resolveActivationServerUrl()).toBe("http://localhost:5100")
    })
  })

  test("a production build uses VINDCOM's activation service with nothing set", () => {
    const savedNodeEnv = process.env.NODE_ENV
    process.env.NODE_ENV = "production"
    delete process.env.ACTIVATION_SERVER_URL
    try {
      expect(resolveActivationServerUrl()).toBe("https://activation.ellmgate.ai")
      expect(ELLMGATE_ACTIVATION_SERVER_URL).toBe("https://activation.ellmgate.ai")
    } finally {
      process.env.NODE_ENV = savedNodeEnv
    }
  })

  test("outside production an override is read and its trailing slashes stripped", () => {
    process.env.ACTIVATION_SERVER_URL = "http://127.0.0.1:5100/"
    expect(resolveActivationServerUrl()).toBe("http://127.0.0.1:5100")
  })

  test("a production build ignores the override and always uses VINDCOM's activation service", () => {
    const savedNodeEnv = process.env.NODE_ENV
    process.env.NODE_ENV = "production"
    process.env.ACTIVATION_SERVER_URL = "https://activation.attacker.example"
    try {
      expect(resolveActivationServerUrl()).toBe("https://activation.ellmgate.ai")
    } finally {
      process.env.NODE_ENV = savedNodeEnv
    }
  })
})

describe("assertActivationServerUrlAllowed", () => {
  let savedNodeEnv: string | undefined

  beforeEach(() => {
    savedNodeEnv = process.env.NODE_ENV
  })

  afterEach(() => {
    if (savedNodeEnv === undefined) {
      delete process.env.NODE_ENV
    } else {
      process.env.NODE_ENV = savedNodeEnv
    }
  })

  test("allows localhost HTTP in development", () => {
    process.env.NODE_ENV = "development"
    expect(() => assertActivationServerUrlAllowed("http://127.0.0.1:5100")).not.toThrow()
    expect(() => assertActivationServerUrlAllowed("http://localhost:5100")).not.toThrow()
  })

  test("rejects localhost HTTP in production", () => {
    process.env.NODE_ENV = "production"
    expect(() => assertActivationServerUrlAllowed("http://127.0.0.1:5100")).toThrow()
  })

  test("allows public HTTPS URLs", () => {
    process.env.NODE_ENV = "production"
    expect(() => assertActivationServerUrlAllowed("https://activate.ellmgate.ai")).not.toThrow()
  })

  test("allows internal/private HTTPS hosts — the URL is trusted operator env config, not user input", () => {
    process.env.NODE_ENV = "production"
    expect(() => assertActivationServerUrlAllowed("https://activation.internal")).not.toThrow()
    expect(() => assertActivationServerUrlAllowed("https://10.0.0.5")).not.toThrow()
    expect(() => assertActivationServerUrlAllowed("https://192.168.1.1")).not.toThrow()
    expect(() => assertActivationServerUrlAllowed("https://[fd00::1]")).not.toThrow()
    expect(() => assertActivationServerUrlAllowed("https://169.254.169.254")).not.toThrow()
  })

  test("rejects a non-HTTPS public URL in production", () => {
    process.env.NODE_ENV = "production"
    expect(() => assertActivationServerUrlAllowed("http://activation.example.com")).toThrow(/HTTPS/i)
  })

  test("names each refusal with a closed reason, not message text", () => {
    process.env.NODE_ENV = "production"
    const reasonOf = (url: string): string | null => {
      try {
        assertActivationServerUrlAllowed(url)
        return null
      } catch (error) {
        return error instanceof UrlValidation.OutboundUrlError ? error.reason : "other"
      }
    }
    expect(reasonOf("http://activation.example.com")).toBe("https_required")
    expect(reasonOf("not a url")).toBe("invalid_url")
    expect(reasonOf("https://activation.example.com")).toBeNull()
  })

  test("rejects a malformed URL", () => {
    expect(() => assertActivationServerUrlAllowed("not a url")).toThrow(/Invalid URL/i)
  })
})

describe("classifyActivationTransport", () => {
  test("classifies a DNS failure by its error code", () => {
    const error = Object.assign(new TypeError("fetch failed"), {
      cause: Object.assign(new Error("getaddrinfo ENOTFOUND activate.example.com"), { code: "ENOTFOUND" }),
    })
    expect(classifyActivationTransport(error)).toBe("dns")
  })

  test("classifies a refused connection by its error code", () => {
    expect(classifyActivationTransport(Object.assign(new Error("x"), { code: "ECONNREFUSED" }))).toBe("refused")
  })

  test("classifies a timeout by its error name", () => {
    expect(classifyActivationTransport(Object.assign(new Error("x"), { name: "TimeoutError" }))).toBe("timeout")
    expect(classifyActivationTransport(new DOMException("x", "AbortError"))).toBe("timeout")
  })

  test("classifies certificate and URL failures by code or class", () => {
    expect(classifyActivationTransport(Object.assign(new Error("x"), { code: "CERT_HAS_EXPIRED" }))).toBe("tls")
    expect(classifyActivationTransport(Object.assign(new TypeError("x"), { code: "ERR_INVALID_URL" }))).toBe(
      "invalid_url",
    )
    expect(classifyActivationTransport(new UrlValidation.OutboundUrlError("invalid_url"))).toBe("invalid_url")
  })

  test("never classifies by message text", () => {
    expect(classifyActivationTransport(new TypeError("fetch failed"))).toBe("unreachable")
    expect(classifyActivationTransport(new Error("request timed out getaddrinfo ENOTFOUND Invalid URL"))).toBe(
      "unreachable",
    )
  })

  test("the thrown error carries fixed text, never the cause text", () => {
    const error = new ActivationTransportError("dns", { cause: new Error("getaddrinfo ENOTFOUND secret.internal") })
    expect(error.failure).toBe("dns")
    expect(error.message).not.toContain("secret.internal")
  })
})

const ACTIVATION_URL = "https://activation.example.com"
const TENANT_ID = "11111111-2222-4333-8444-555555555555"
const TENANT_API_KEY = String(activationFixtureData("register.json").tenantApiKey)
const LICENSE_KEY = "IRB-ENTERPRISE-CONTRACT-KEY"
const ACTIVATE_REQUEST = { licenseKey: LICENSE_KEY, registrantEmail: "admin@acme.example", companyName: "Acme" }

type RecordedCall = { url: string; method: string; headers: Headers; body: string }

function jsonBody(call: RecordedCall | undefined): unknown {
  return JSON.parse(call?.body ?? "null")
}

describe("activation server contract (golden fixtures)", () => {
  let restore: (() => void) | null = null

  afterEach(() => {
    restore?.()
    restore = null
  })

  function respondWith(respond: (call: RecordedCall) => Response): RecordedCall[] {
    restore?.()
    const calls: RecordedCall[] = []
    const spy = spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const call: RecordedCall = {
        url: String(input),
        method: init?.method ?? "GET",
        headers: new Headers(init?.headers),
        body: typeof init?.body === "string" ? init.body : "",
      }
      calls.push(call)
      return respond(call)
    })
    restore = () => spy.mockRestore()
    return calls
  }

  test("verify posts a trimmed licence key with the tenant Bearer and parses verify.json", async () => {
    const calls = respondWith(() => activationFixtureResponse("verify.json"))
    const result = await verifyActivationLicenseKey({
      activationServerUrl: ACTIVATION_URL,
      tenantApiKey: TENANT_API_KEY,
      licenseKey: `${LICENSE_KEY}\n`,
    })
    expect(result).toEqual({ valid: true, tier: "enterprise", expiresAt: "2099-01-01T00:00:00.000Z" })
    expect(calls[0]?.url).toBe(`${ACTIVATION_URL}/api/v1/license/verify`)
    expect(calls[0]?.headers.get("authorization")).toBe(`Bearer ${TENANT_API_KEY}`)
    expect(jsonBody(calls[0])).toEqual({ licenseKey: LICENSE_KEY })
  })

  test("status is a GET with the tenant Bearer and Accept, no body and no licence key, and parses status.json", async () => {
    const calls = respondWith(() => activationFixtureResponse("status.json"))
    const status = await fetchActivationLicenseStatus({
      activationServerUrl: ACTIVATION_URL,
      tenantApiKey: TENANT_API_KEY,
    })
    expect(status).toEqual(activationFixtureData("status.json"))
    expect(calls[0]?.method).toBe("GET")
    expect(calls[0]?.url).toBe(`${ACTIVATION_URL}/api/v1/license/status`)
    expect(calls[0]?.headers.get("authorization")).toBe(`Bearer ${TENANT_API_KEY}`)
    expect(calls[0]?.headers.get("user-agent")).toMatch(/^Ellmgate-Admin-Console\/[0-9A-Za-z.+-]+$/)
    expect(calls[0]?.headers.get("accept")).toBe("application/json")
    expect(calls[0]?.headers.get("content-type")).toBeNull()
    expect(calls[0]?.body).toBe("")
  })

  test("every activation POST sends Accept with its JSON Content-Type", async () => {
    const calls = respondWith(() => activationFixtureResponse("verify.json"))
    await verifyActivationLicenseKey({
      activationServerUrl: ACTIVATION_URL,
      tenantApiKey: TENANT_API_KEY,
      licenseKey: LICENSE_KEY,
    })
    expect(calls[0]?.headers.get("accept")).toBe("application/json")
    expect(calls[0]?.headers.get("content-type")).toBe("application/json")
  })

  test("activate parses activate.json and sends the key trimmed", async () => {
    const calls = respondWith(() => activationFixtureResponse("activate.json"))
    const data = await activateActivationLicenseKey({
      activationServerUrl: ACTIVATION_URL,
      tenantApiKey: TENANT_API_KEY,
      request: { ...ACTIVATE_REQUEST, licenseKey: ` ${LICENSE_KEY}\n` },
    })
    expect(data.tenantId).toBe(TENANT_ID)
    expect(data.tier).toBe("enterprise")
    expect(data.status).toBe("active")
    expect(jsonBody(calls[0])).toMatchObject({ licenseKey: LICENSE_KEY })
  })

  test("activate fails closed with a typed error when the tier is 'free'", async () => {
    respondWith(() => Response.json({ data: { ...activationFixtureData("activate.json"), tier: "free" } }))
    const outcome = activateActivationLicenseKey({
      activationServerUrl: ACTIVATION_URL,
      tenantApiKey: TENANT_API_KEY,
      request: ACTIVATE_REQUEST,
    })
    await expect(outcome).rejects.toBeInstanceOf(ActivationContractError)
  })

  test("activate fails closed with a typed error when fields are missing", async () => {
    const full = activationFixtureData("activate.json")
    const partial = Object.fromEntries(Object.entries(full).filter(([key]) => key !== "features" && key !== "status"))
    respondWith(() => Response.json({ data: partial }))
    const outcome = activateActivationLicenseKey({
      activationServerUrl: ACTIVATION_URL,
      tenantApiKey: TENANT_API_KEY,
      request: ACTIVATE_REQUEST,
    })
    await expect(outcome).rejects.toBeInstanceOf(ActivationContractError)
  })

  test("activate maps the server refusal to a house error body without echoing its text", async () => {
    respondWith(() => Response.json({ error: "Invalid license key signature at /srv/keys" }, { status: 400 }))
    const outcome = activateActivationLicenseKey({
      activationServerUrl: ACTIVATION_URL,
      tenantApiKey: TENANT_API_KEY,
      request: ACTIVATE_REQUEST,
    })
    await expect(outcome).rejects.toBeInstanceOf(ActivationHttpError)
    const error = await outcome.catch((thrown: unknown) => thrown)
    if (!(error instanceof ActivationHttpError)) throw new Error("expected an ActivationHttpError")
    expect(error.upstreamStatus).toBe(400)
    expect(error.body).toEqual({
      code: "activation_rejected",
      message: "The activation server rejected the licence request. Check the licence key and try again.",
      status: 422,
    })
    expect(JSON.stringify(error.body)).not.toContain("/srv/keys")
    expect(error.message).not.toContain("/srv/keys")
  })

  test("a rate-limited refusal carries the server's Retry-After, capped at one hour", async () => {
    respondWith(() => Response.json({ error: "Too many requests" }, { status: 429, headers: { "Retry-After": "90" } }))
    const outcome = verifyActivationLicenseKey({
      activationServerUrl: ACTIVATION_URL,
      tenantApiKey: TENANT_API_KEY,
      licenseKey: LICENSE_KEY,
    })
    await expect(outcome).rejects.toMatchObject({ body: { code: "activation_rate_limited", retryAfterSeconds: 90 } })
    expect(new ActivationHttpError(429, "7200").body.retryAfterSeconds).toBe(3600)
    expect(new ActivationHttpError(429, null).body.retryAfterSeconds).toBe(60)
  })

  test("every refusal status maps to a fixed house code and a console status", () => {
    expect(
      [400, 401, 403, 404, 409, 422, 429, 500, 503].map((status) => {
        const { code, status: reply } = new ActivationHttpError(status, null).body
        return [code, reply]
      }),
    ).toEqual([
      ["activation_rejected", 422],
      ["activation_unauthorized", 502],
      ["activation_blocked", 502],
      ["activation_not_found", 422],
      ["activation_conflict", 409],
      ["activation_rejected", 422],
      ["activation_rate_limited", 429],
      ["activation_unavailable", 502],
      ["activation_unavailable", 502],
    ])
  })

  test("community activation parses activate-community.json", async () => {
    respondWith(() => activationFixtureResponse("activate-community.json"))
    const data = await activateCommunityLicense({
      activationServerUrl: ACTIVATION_URL,
      tenantId: TENANT_ID,
      tenantName: "Acme Corp",
      registrationToken: "a".repeat(64),
      registrantEmail: "admin@acme.example",
      adminConsoleIp: "198.51.100.10",
      adminConsoleVersion: "2.4.0",
    })
    expect(data.tier).toBe("community")
    expect(data.licenseKey).toBe("IRB-COMMUNITY-REDACTED.REDACTED")
    expect(data.attribution?.adminConsoleVersion).toBe("2.4.0")
  })

  test("community activation rejects a 'free' tier", async () => {
    respondWith(() => Response.json({ data: { ...activationFixtureData("activate-community.json"), tier: "free" } }))
    const outcome = activateCommunityLicense({
      activationServerUrl: ACTIVATION_URL,
      tenantId: TENANT_ID,
      tenantName: "Acme Corp",
      registrationToken: "a".repeat(64),
      registrantEmail: "admin@acme.example",
      adminConsoleIp: "198.51.100.10",
    })
    await expect(outcome).rejects.toBeInstanceOf(ActivationContractError)
  })

  test("register parses register.json and rejects a response without an API key", async () => {
    respondWith(() => activationFixtureResponse("register.json"))
    const params = {
      activationServerUrl: ACTIVATION_URL,
      tenantId: TENANT_ID,
      tenantName: "Acme Corp",
      registrationToken: "a".repeat(64),
    }
    await expect(selfRegisterActivationTenant(params)).resolves.toEqual({
      tenantId: TENANT_ID,
      tenantApiKey: TENANT_API_KEY,
    })
    respondWith(() => Response.json({ data: { tenantId: TENANT_ID } }))
    await expect(selfRegisterActivationTenant(params)).rejects.toBeInstanceOf(ActivationContractError)
  })

  test("deactivate sends Bearer plus {reason} and reports success only on 2xx (deactivate.json)", async () => {
    const calls = respondWith(() => activationFixtureResponse("deactivate.json"))
    const params = { activationServerUrl: ACTIVATION_URL, tenantApiKey: TENANT_API_KEY, reason: "Moving servers" }
    await expect(deactivateActivationLicense(params)).resolves.toEqual({ notified: true })
    expect(calls[0]?.url).toBe(`${ACTIVATION_URL}/api/v1/license/deactivate`)
    expect(calls[0]?.headers.get("authorization")).toBe(`Bearer ${TENANT_API_KEY}`)
    expect(jsonBody(calls[0])).toEqual({ reason: "Moving servers" })

    respondWith(() => Response.json({ error: "Invalid request body" }, { status: 400 }))
    await expect(deactivateActivationLicense(params)).resolves.toEqual({ notified: false, status: 400 })
  })

  test("enterprise request fails closed before encrypting when the encryption key response is malformed", async () => {
    const calls = respondWith(() => Response.json({ data: { keyId: "" } }))
    const outcome = submitEnterpriseLicenseRequest({
      activationServerUrl: ACTIVATION_URL,
      payload: {
        tenantId: TENANT_ID,
        tenantName: "Acme Corp",
        registrationToken: "a".repeat(64),
        registrantEmail: "admin@acme.example",
      },
    })
    await expect(outcome).rejects.toBeInstanceOf(ActivationContractError)
    expect(calls).toHaveLength(1)
  })

  test("heartbeat signs exactly the bytes it sends and parses heartbeat.json", async () => {
    const calls = respondWith(() => activationFixtureResponse("heartbeat.json"))
    const payload = {
      tenantId: TENANT_ID,
      licenseKey: LICENSE_KEY,
      currentSeatCount: 3,
      adminConsoleVersion: "2.4.0",
      sentAt: "2026-06-01T00:00:00.000Z",
    }
    const delivery = await postActivationHeartbeat({
      activationServerUrl: ACTIVATION_URL,
      tenantApiKey: TENANT_API_KEY,
      payload,
    })
    expect(delivery).toEqual({ kind: "accepted", data: activationFixtureData("heartbeat.json") })
    const call = calls[0]
    expect(call?.url).toBe(`${ACTIVATION_URL}/api/v1/license/heartbeat`)
    expect(call?.headers.get("authorization")).toBe(`Bearer ${TENANT_API_KEY}`)
    expect(call?.headers.get("user-agent")).toMatch(/^Ellmgate-Admin-Console\/[0-9A-Za-z.+-]+$/)
    expect(jsonBody(call)).toEqual(payload)
    const signature = call?.headers.get(HEARTBEAT_HMAC_HEADER) ?? ""
    expect(await verifyHeartbeatPayload(call?.body ?? "", signature, TENANT_API_KEY, TENANT_ID)).toBe(true)
    expect(await verifyHeartbeatPayload(call?.body ?? "", signature, "ellmgate_other_key", TENANT_ID)).toBe(false)
  })
})
