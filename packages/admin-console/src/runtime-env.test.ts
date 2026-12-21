import { describe, expect, test } from "bun:test"

const { redisUrlSatisfiesTlsRequirement } = await import("./runtime-env")

describe("redisUrlSatisfiesTlsRequirement", () => {
  test("rejects plaintext redis:// when SECURE_COOKIES=true (the bypass)", () => {
    expect(redisUrlSatisfiesTlsRequirement({ redisUrl: "redis://prod-redis:6379", secureCookies: "true" })).toBe(false)
  })

  test("accepts rediss:// (TLS) when SECURE_COOKIES=true", () => {
    expect(redisUrlSatisfiesTlsRequirement({ redisUrl: "rediss://prod-redis:6379", secureCookies: "true" })).toBe(true)
  })

  test("requires explicit development even when SECURE_COOKIES=false", () => {
    expect(redisUrlSatisfiesTlsRequirement({ redisUrl: "redis://localhost:6379", secureCookies: "false" })).toBe(false)
  })

  test("a legacy Redis override cannot permit production plaintext", () => {
    expect(
      redisUrlSatisfiesTlsRequirement({
        redisUrl: "redis://127.0.0.1:6379",
        secureCookies: "true",
        requireRedisTls: "false",
      }),
    ).toBe(false)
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

  test.each(["unix:///var/run/redis.sock", "/var/run/redis.sock"])(
    "refuses a socket without a verified local IPC policy %s",
    (redisUrl) => {
      expect(redisUrlSatisfiesTlsRequirement({ redisUrl, secureCookies: "true" })).toBe(false)
    },
  )

  test.each(["REDIS://redis:6379", "redis:redis:6379", "redis:6379", "//redis:6379", "unix://redis/redis.sock"])(
    "refuses alternate spellings of an unencrypted network address %s",
    (redisUrl) => expect(redisUrlSatisfiesTlsRequirement({ redisUrl, secureCookies: "true" })).toBe(false),
  )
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

describe("GATEWAY_URL runtime validation", () => {
  test("enforces the same HTTPS boundary as boot unless running explicitly in local development", async () => {
    const { env } = await import("./runtime-env")
    const localSettings = {
      ADMIN_CONSOLE_DOTENV_DISABLED: "true",
      ADMIN_CONSOLE_URL: "https://console.example.invalid",
      DATABASE_URL: "postgresql://example.invalid/console",
      ELLMGATE_ALLOW_LOCAL_HTTP: "false",
      ELLMGATE_ENV: "development",
      ENCRYPTION_KEY: "x".repeat(32),
      GATEWAY_URL: "http://127.0.0.1:8787",
      NODE_ENV: "development",
      REDIS_URL: "rediss://redis.example.invalid:6379",
    }
    const prior = Object.entries(localSettings).map(([key]) => [key, process.env[key]] as const)
    Object.assign(process.env, localSettings)
    try {
      expect(() => env()).toThrow("GATEWAY_URL must use HTTPS")
      process.env.ELLMGATE_ALLOW_LOCAL_HTTP = "true"
      expect(env().GATEWAY_URL).toBe("http://127.0.0.1:8787")
      process.env.NODE_ENV = "production"
      expect(() => env()).toThrow("GATEWAY_URL must use HTTPS")
      process.env.ELLMGATE_ALLOW_LOCAL_HTTP = "false"
      process.env.GATEWAY_URL = "https://gateway.example.invalid/"
      expect(env().GATEWAY_URL).toBe("https://gateway.example.invalid")
    } finally {
      for (const [key, value] of prior) {
        if (value === undefined) delete process.env[key]
        else process.env[key] = value
      }
    }
  })
})

describe("retired settings", () => {
  test("the activation admin API key is no longer part of the console environment", async () => {
    const source = await Bun.file(new URL("./runtime-env.ts", import.meta.url)).text()
    expect(source).not.toContain("ACTIVATION_" + "ADMIN_API_KEY")
  })
})
