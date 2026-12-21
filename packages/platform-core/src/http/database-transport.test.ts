import { describe, expect, it } from "bun:test"
import { postgresTlsOptions, redisTlsOptions, redisUrlSatisfiesTlsRequirement } from "./database-transport"

describe("database transport fails closed", () => {
  it.each([
    {},
    { ELLMGATE_ENV: "production" },
    { ELLMGATE_ENV: "test" },
    { ELLMGATE_ENV: "development", NODE_ENV: "production" },
  ])("requires verified TLS for %j", (env) => {
    expect(postgresTlsOptions("postgresql://database.example/main", "", env).ssl).toMatchObject({
      rejectUnauthorized: true,
      minVersion: "TLSv1.2",
      servername: "database.example",
    })
    for (const mode of ["disable", "allow", "prefer", "require", "verify-ca"]) {
      expect(() => postgresTlsOptions(`postgresql://database.example/main?sslmode=${mode}`, "", env)).toThrow(
        "verify-full",
      )
    }
    expect(() => redisTlsOptions("redis://127.0.0.1:6379", "", env)).toThrow("rediss")
    expect(
      redisUrlSatisfiesTlsRequirement({
        redisUrl: "redis://redis:6379",
        environment: env,
        requireRedisTls: "false",
        secureCookies: "false",
      }),
    ).toBe(false)
  })

  it("uses verified default roots for rediss without a scoped CA", () => {
    expect(redisTlsOptions("rediss://redis.example:6380", "", {}).tls).toMatchObject({
      rejectUnauthorized: true,
      minVersion: "TLSv1.2",
      servername: "redis.example",
    })
  })

  it("permits plaintext only with explicit development", () => {
    const env = { ELLMGATE_ENV: "development" }
    expect(postgresTlsOptions("postgresql://database/main", "", env)).toEqual({})
    expect(redisTlsOptions("redis://redis:6379", "", env)).toEqual({})
  })
})
