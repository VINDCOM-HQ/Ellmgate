import { describe, expect, it } from "bun:test"
import { SessionAssurance } from "./session-assurance"

function token(payload: Record<string, unknown>): string {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url")
  return `${encode({ alg: "RS256" })}.${encode(payload)}.signature`
}

describe("SessionAssurance.fromIdToken", () => {
  it("reports identity provider sign-in times when the ID token carries auth_time", () => {
    expect(SessionAssurance.fromIdToken(token({ sub: "u", auth_time: 1_800_000_000 }))).toBe("idp_auth_time")
  })

  it("reports engine-tracked sessions when auth_time is missing or malformed", () => {
    for (const payload of [{ sub: "u" }, { auth_time: "1800000000" }, { auth_time: 1.5 }, { auth_time: -1 }]) {
      expect(SessionAssurance.fromIdToken(token(payload)), JSON.stringify(payload)).toBe("engine_tracked")
    }
  })

  it("cannot tell from an empty or opaque token", () => {
    for (const value of [null, undefined, "", "opaque-access-token", "a.%%%.b"]) {
      expect(SessionAssurance.fromIdToken(value), String(value)).toBe("unknown")
    }
  })
})

describe("SessionAssurance.guidance", () => {
  it("gives every supported provider actionable guidance with a documentation link", () => {
    for (const provider of ["entra", "google", "okta", "auth0", "keycloak", "oidc", "local"]) {
      const guidance = SessionAssurance.guidance(provider)
      expect(guidance.text.length, provider).toBeGreaterThan(20)
      expect(guidance.link.startsWith("https://"), provider).toBe(true)
    }
    expect(SessionAssurance.guidance("entra").text).toContain("auth_time")
    expect(SessionAssurance.guidance("unheard-of")).toEqual(SessionAssurance.guidance("oidc"))
  })
})
