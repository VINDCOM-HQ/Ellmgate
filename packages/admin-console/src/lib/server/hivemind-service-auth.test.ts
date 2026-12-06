import { afterEach, describe, expect, it, mock } from "bun:test"
import { ApiError } from "./api-utils"

const GATEWAY_TOKEN = "gateway-service-token-0123456789abcdef"
const HIVEMIND_TOKEN = "hivemind-service-token-0123456789abcd"

let hivemindToken: string | undefined = HIVEMIND_TOKEN
let gatewayToken: string | undefined = GATEWAY_TOKEN

mock.module("#runtime-env", () => ({
  env: () => ({
    HIVEMIND_SERVICE_TOKEN: hivemindToken,
    GATEWAY_TO_CONSOLE_TOKEN: gatewayToken,
  }),
}))

const { requireHiveMindService } = await import("./hivemind-service-auth")
const { requireGatewayService } = await import("./gateway-auth")

function bearer(token: string): Request {
  return new Request("http://localhost/internal/v1/hivemind/entitlement", {
    headers: { authorization: `Bearer ${token}` },
  })
}

afterEach(() => {
  hivemindToken = HIVEMIND_TOKEN
  gatewayToken = GATEWAY_TOKEN
})

describe("requireHiveMindService", () => {
  it("returns 503 when the server token is missing", () => {
    hivemindToken = undefined
    expect(() => requireHiveMindService(bearer(HIVEMIND_TOKEN))).toThrow(ApiError)
    try {
      requireHiveMindService(bearer(HIVEMIND_TOKEN))
    } catch (error) {
      expect(error).toBeInstanceOf(ApiError)
      expect((error as ApiError).status).toBe(503)
    }
  })

  it("denies a request with no Authorization header", () => {
    expect(() => requireHiveMindService(new Request("http://localhost/"))).toThrow(ApiError)
    try {
      requireHiveMindService(new Request("http://localhost/"))
    } catch (error) {
      expect((error as ApiError).status).toBe(401)
    }
  })

  it("accepts any case of the scheme and extra whitespace", () => {
    for (const authorization of [
      `bearer ${HIVEMIND_TOKEN}`,
      `BEARER   ${HIVEMIND_TOKEN}`,
      ` Bearer ${HIVEMIND_TOKEN} `,
    ]) {
      const request = new Request("http://localhost/", { headers: { authorization } })
      expect(() => requireHiveMindService(request)).not.toThrow()
    }
  })

  it("denies a wrong token", () => {
    expect(() => requireHiveMindService(bearer("wrong-hivemind-service-token-32chars!!"))).toThrow(ApiError)
    try {
      requireHiveMindService(bearer("wrong-hivemind-service-token-32chars!!"))
    } catch (error) {
      expect((error as ApiError).status).toBe(401)
    }
  })

  it("denies a short or malformed token", () => {
    expect(() => requireHiveMindService(bearer("short"))).toThrow(ApiError)
    expect(() =>
      requireHiveMindService(new Request("http://localhost/", { headers: { authorization: "Basic x" } })),
    ).toThrow(ApiError)
  })

  it("accepts the configured HiveMind service token", () => {
    expect(() => requireHiveMindService(bearer(HIVEMIND_TOKEN))).not.toThrow()
  })

  it("does not accept the Gateway service token", () => {
    expect(() => requireHiveMindService(bearer(GATEWAY_TOKEN))).toThrow(ApiError)
    try {
      requireHiveMindService(bearer(GATEWAY_TOKEN))
    } catch (error) {
      expect((error as ApiError).status).toBe(401)
    }
  })
})

describe("requireGatewayService remains scoped to the Gateway token", () => {
  it("does not accept the HiveMind service token on Gateway routes", () => {
    expect(() => requireGatewayService(bearer(HIVEMIND_TOKEN))).toThrow(ApiError)
    try {
      requireGatewayService(bearer(HIVEMIND_TOKEN))
    } catch (error) {
      expect((error as ApiError).status).toBe(401)
    }
  })

  it("still accepts the Gateway service token", () => {
    expect(() => requireGatewayService(bearer(GATEWAY_TOKEN))).not.toThrow()
  })
})
