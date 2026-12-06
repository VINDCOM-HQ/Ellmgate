import { beforeEach, describe, expect, it, mock } from "bun:test"

const TOKEN = "gateway-to-console-token-0123456789"
const OUTBOUND_TOKEN = "console-to-gateway-token-0123456789"
const GATEWAY_URL = "https://gateway.example.internal"
let configuredToken: string | undefined = TOKEN
let configuredOutboundToken: string | undefined = OUTBOUND_TOKEN
let configuredGatewayUrl: string | undefined = GATEWAY_URL

mock.module("#runtime-env", () => ({
  env: () => ({
    GATEWAY_TO_CONSOLE_TOKEN: configuredToken,
    CONSOLE_TO_GATEWAY_TOKEN: configuredOutboundToken,
    GATEWAY_URL: configuredGatewayUrl,
  }),
}))

const { gatewayServiceTarget, presentedBearer, presentsGatewayServiceToken, requireGatewayService } = await import(
  "./gateway-auth"
)

function status(authorization: string | null): number {
  const headers = new Headers()
  if (authorization !== null) headers.set("authorization", authorization)
  try {
    requireGatewayService(new Request("http://localhost/internal/v1/gateway/x", { headers }))
    return 200
  } catch (error) {
    return (error as { status?: number }).status ?? 500
  }
}

beforeEach(() => {
  configuredToken = TOKEN
  configuredOutboundToken = OUTBOUND_TOKEN
  configuredGatewayUrl = GATEWAY_URL
})

describe("requireGatewayService", () => {
  it("accepts the configured token", () => {
    expect(status(`Bearer ${TOKEN}`)).toBe(200)
  })

  it("fails closed with 503 when no token is configured", () => {
    configuredToken = undefined
    expect(status(`Bearer ${TOKEN}`)).toBe(503)
  })

  it.each([
    ["a missing header", null],
    ["a non-bearer scheme", `Basic ${TOKEN}`],
    ["a shorter token", "Bearer short"],
    ["a longer token", `Bearer ${TOKEN}${TOKEN}`],
    ["a same-length wrong token", `Bearer ${"x".repeat(TOKEN.length)}`],
    ["a token differing only in the last character", `Bearer ${TOKEN.slice(0, -1)}X`],
  ])("refuses %s with 401", (_label, authorization) => {
    expect(status(authorization)).toBe(401)
  })

  it("refuses with the unauthorized code and a sentence, never the code as its message", () => {
    try {
      requireGatewayService(new Request("http://localhost/internal/v1/gateway/x"))
      throw new Error("accepted")
    } catch (error) {
      const refusal = error as { code?: string; message: string }
      expect(refusal.code).toBe("unauthorized")
      expect(refusal.message).toBe("The service credential is missing or not valid.")
    }
  })

  it("refuses the console-to-gateway token, which only authenticates the other direction", () => {
    expect(status(`Bearer ${OUTBOUND_TOKEN}`)).toBe(401)
  })

  it("compares digests of equal length so token length is never a branch", async () => {
    const source = await Bun.file(new URL("./gateway-auth.ts", import.meta.url)).text()
    expect(source).toContain('createHash("sha256")')
    expect(source).not.toContain("a.length === b.length")
  })
})

describe("presentsGatewayServiceToken", () => {
  function presents(authorization: string | null): boolean {
    const headers = new Headers()
    if (authorization !== null) headers.set("authorization", authorization)
    return presentsGatewayServiceToken(new Request("http://localhost/internal/v1/gateway/x", { headers }))
  }

  it("is true only for the configured token", () => {
    expect(presents(`Bearer ${TOKEN}`)).toBe(true)
    expect(presents(`bearer ${TOKEN}`)).toBe(true)
    expect(presents(null)).toBe(false)
    expect(presents(`Bearer ${TOKEN.slice(0, -1)}X`)).toBe(false)
    expect(presents(`Bearer ${TOKEN}${TOKEN}`)).toBe(false)
    expect(presents(`Basic ${TOKEN}`)).toBe(false)
  })

  it("is false when no token is configured, whatever is presented", () => {
    configuredToken = undefined
    expect(presents(`Bearer ${TOKEN}`)).toBe(false)
    expect(presents("Bearer ")).toBe(false)
  })
})

describe("gatewayServiceTarget", () => {
  it("addresses the gateway with the console-to-gateway token as a Bearer credential", () => {
    expect(gatewayServiceTarget()).toEqual({
      status: "configured",
      baseUrl: GATEWAY_URL,
      authorization: `Bearer ${OUTBOUND_TOKEN}`,
    })
  })

  it("never sends the gateway-to-console token outbound", () => {
    const target = gatewayServiceTarget()
    expect(target.status === "configured" ? target.authorization : "").not.toContain(TOKEN)
  })

  it("reports a deployment with no gateway as not configured", () => {
    configuredGatewayUrl = undefined
    configuredOutboundToken = undefined
    expect(gatewayServiceTarget()).toEqual({ status: "not_configured" })
  })

  it.each([
    ["a URL without a token", GATEWAY_URL, undefined],
    ["a token without a URL", undefined, OUTBOUND_TOKEN],
    ["a blank token", GATEWAY_URL, "   "],
  ])("reports %s as misconfigured", (_label, url, token) => {
    configuredGatewayUrl = url
    configuredOutboundToken = token
    expect(gatewayServiceTarget()).toEqual({ status: "misconfigured" })
  })
})

describe("presentedBearer", () => {
  function bearer(authorization: string | null): string | null {
    const headers = new Headers()
    if (authorization !== null) headers.set("authorization", authorization)
    return presentedBearer(new Request("http://localhost/api/v1/models", { headers }))
  }

  it("returns the token after a case-insensitive Bearer scheme", () => {
    expect(bearer("Bearer abc.def")).toBe("abc.def")
    expect(bearer("bearer abc")).toBe("abc")
    expect(bearer("BEARER   abc")).toBe("abc")
  })

  it("returns null for a missing header, another scheme or an empty token", () => {
    expect(bearer(null)).toBeNull()
    expect(bearer("Basic abc")).toBeNull()
    expect(bearer("Bearer")).toBeNull()
    expect(bearer("Bearer ")).toBeNull()
  })
})
