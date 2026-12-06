import { describe, expect, it } from "bun:test"
import { SignInFreshness } from "../src/oidc/sign-in-freshness"

const AUTH_TIME_CLAIMS = JSON.stringify({ id_token: { auth_time: { essential: true } } })

describe("SignInFreshness.params", () => {
  it("asks every standard sign-in for auth_time with a 30 day max_age", () => {
    expect(SignInFreshness.DEFAULT_MAX_AGE_SECONDS).toBe(2_592_000)
    expect(SignInFreshness.params(false, {})).toEqual({ max_age: "2592000" })
  })

  it("forces a fresh login with prompt=login and max_age=0 when the provider lists login or lists no prompts", () => {
    expect(SignInFreshness.params(true, {})).toEqual({ prompt: "login", max_age: "0" })
    expect(SignInFreshness.params(true, { prompt_values_supported: ["none", "login", "consent"] })).toEqual({
      prompt: "login",
      max_age: "0",
    })
  })

  it("falls back to select_account, still with max_age=0, when the provider does not support prompt=login", () => {
    expect(SignInFreshness.params(true, { prompt_values_supported: ["none", "consent", "select_account"] })).toEqual({
      prompt: "select_account",
      max_age: "0",
    })
  })

  it("requests auth_time as an essential claim only when the provider supports the claims parameter", () => {
    expect(SignInFreshness.params(false, { claims_parameter_supported: true })).toEqual({
      max_age: "2592000",
      claims: AUTH_TIME_CLAIMS,
    })
    expect(SignInFreshness.params(true, { claims_parameter_supported: true })).toEqual({
      prompt: "login",
      max_age: "0",
      claims: AUTH_TIME_CLAIMS,
    })
    expect(SignInFreshness.params(false, { claims_parameter_supported: false })).toEqual({ max_age: "2592000" })
  })
})
