import { describe, expect, test } from "bun:test"

const { redisUrlSatisfiesTlsRequirement } = await import("./runtime-env")

describe("redisUrlSatisfiesTlsRequirement", () => {
  test("rejects plaintext redis:// when SECURE_COOKIES=true (the bypass)", () => {
    expect(redisUrlSatisfiesTlsRequirement({ redisUrl: "redis://prod-redis:6379", secureCookies: "true" })).toBe(false)
  })

  test("accepts rediss:// (TLS) when SECURE_COOKIES=true", () => {
    expect(redisUrlSatisfiesTlsRequirement({ redisUrl: "rediss://prod-redis:6379", secureCookies: "true" })).toBe(true)
  })

  test("allows plaintext redis:// in dev when SECURE_COOKIES=false", () => {
    expect(redisUrlSatisfiesTlsRequirement({ redisUrl: "redis://localhost:6379", secureCookies: "false" })).toBe(true)
  })

  test("explicit REQUIRE_REDIS_TLS=false permits plaintext even with Secure cookies (out-of-band TLS)", () => {
    expect(
      redisUrlSatisfiesTlsRequirement({
        redisUrl: "redis://127.0.0.1:6379",
        secureCookies: "true",
        requireRedisTls: "false",
      }),
    ).toBe(true)
  })

  test("explicit REQUIRE_REDIS_TLS=true enforces TLS even when cookies are not Secure", () => {
    expect(
      redisUrlSatisfiesTlsRequirement({
        redisUrl: "redis://localhost:6379",
        secureCookies: "false",
        requireRedisTls: "true",
      }),
    ).toBe(false)
    expect(
      redisUrlSatisfiesTlsRequirement({
        redisUrl: "rediss://localhost:6379",
        secureCookies: "false",
        requireRedisTls: "true",
      }),
    ).toBe(true)
  })

  test("does not reject non-redis schemes (e.g. unix sockets) — left to ioredis", () => {
    expect(redisUrlSatisfiesTlsRequirement({ redisUrl: "unix:///var/run/redis.sock", secureCookies: "true" })).toBe(
      true,
    )
  })
})

describe("passwordBreachLookupMode", () => {
  test("is off when unset or blank", async () => {
    const { passwordBreachLookupMode } = await import("./runtime-env")
    expect(passwordBreachLookupMode(undefined)).toBe("off")
    expect(passwordBreachLookupMode("")).toBe("off")
    expect(passwordBreachLookupMode("  ")).toBe("off")
  })

  test("accepts off and hibp", async () => {
    const { passwordBreachLookupMode } = await import("./runtime-env")
    expect(passwordBreachLookupMode("off")).toBe("off")
    expect(passwordBreachLookupMode("hibp")).toBe("hibp")
    expect(passwordBreachLookupMode(" hibp ")).toBe("hibp")
  })

  test("refuses any other value rather than guessing", async () => {
    const { passwordBreachLookupMode } = await import("./runtime-env")
    expect(() => passwordBreachLookupMode("true")).toThrow(/PASSWORD_BREACH_LOOKUP/)
    expect(() => passwordBreachLookupMode("pwned")).toThrow(/PASSWORD_BREACH_LOOKUP/)
  })
})

describe("ADMIN_SETUP_TOKEN", () => {
  test("is optional", async () => {
    const { adminSetupTokenSchema } = await import("./runtime-env")
    expect(adminSetupTokenSchema.safeParse(undefined).success).toBe(true)
  })

  test("refuses a token shorter than 32 characters so boot fails", async () => {
    const { adminSetupTokenSchema } = await import("./runtime-env")
    const result = adminSetupTokenSchema.safeParse("x".repeat(31))
    expect(result.success).toBe(false)
    expect(result.error?.issues[0]?.message).toContain("ADMIN_SETUP_TOKEN must be at least 32 characters")
  })

  test("accepts a 32 character token", async () => {
    const { adminSetupTokenSchema } = await import("./runtime-env")
    expect(adminSetupTokenSchema.safeParse("x".repeat(32)).success).toBe(true)
  })
})

describe("gateway service tokens", () => {
  const inbound = "g".repeat(32)
  const outbound = "c".repeat(32)

  test("accept one distinct token per direction", async () => {
    const { gatewayServiceTokensAreDistinct } = await import("./runtime-env")
    expect(gatewayServiceTokensAreDistinct({ gatewayToConsole: inbound, consoleToGateway: outbound })).toBe(true)
  })

  test("refuse the same secret in both directions", async () => {
    const { gatewayServiceTokensAreDistinct } = await import("./runtime-env")
    expect(gatewayServiceTokensAreDistinct({ gatewayToConsole: inbound, consoleToGateway: ` ${inbound} ` })).toBe(false)
  })

  test("leave an unset direction to the per-route configuration checks", async () => {
    const { gatewayServiceTokensAreDistinct } = await import("./runtime-env")
    expect(gatewayServiceTokensAreDistinct({ gatewayToConsole: inbound })).toBe(true)
    expect(gatewayServiceTokensAreDistinct({ consoleToGateway: outbound })).toBe(true)
  })

  test("the single shared gateway service token is no longer part of the console environment", async () => {
    const source = await Bun.file(new URL("./runtime-env.ts", import.meta.url)).text()
    expect(source).not.toContain("GATEWAY_" + "SERVICE_TOKEN")
    expect(source).toContain("GATEWAY_TO_CONSOLE_TOKEN")
    expect(source).toContain("CONSOLE_TO_GATEWAY_TOKEN")
  })
})

describe("retired settings", () => {
  test("the activation admin API key is no longer part of the console environment", async () => {
    const source = await Bun.file(new URL("./runtime-env.ts", import.meta.url)).text()
    expect(source).not.toContain("ACTIVATION_" + "ADMIN_API_KEY")
  })
})
