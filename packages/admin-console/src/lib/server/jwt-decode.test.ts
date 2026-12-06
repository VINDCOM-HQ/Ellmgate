import { describe, expect, test } from "bun:test"
import { tokenTimes } from "./jwt-decode"

function token(payload: Record<string, unknown>): string {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url")
  return `${encode({ alg: "RS256" })}.${encode(payload)}.signature`
}

describe("tokenTimes", () => {
  test("reads whole-second auth_time and iat claims", () => {
    expect(tokenTimes(token({ auth_time: 1_800_000_000, iat: 1_800_000_100 }))).toEqual({
      bearerAuthTime: 1_800_000_000,
      bearerIssuedAt: 1_800_000_100,
    })
  })

  test("drops malformed claims and tolerates tokens that are not JWTs", () => {
    expect(tokenTimes(token({ auth_time: "1800000000", iat: 1.5 }))).toEqual({
      bearerAuthTime: undefined,
      bearerIssuedAt: undefined,
    })
    expect(tokenTimes("opaque")).toEqual({})
  })
})
