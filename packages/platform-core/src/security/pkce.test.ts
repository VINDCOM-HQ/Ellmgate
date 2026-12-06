import { describe, expect, it } from "bun:test"
import {
  CODE_CHALLENGE_METHOD,
  CodeVerifierSchema,
  createPkcePair,
  generateCodeChallenge,
  generateCodeVerifier,
  isValidCodeVerifier,
} from "./pkce"

const RFC7636_VERIFIER = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"
const RFC7636_CHALLENGE = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"
const UNRESERVED = /^[A-Za-z0-9\-._~]+$/

describe("generateCodeChallenge (RFC 7636 S256)", () => {
  it("matches the RFC 7636 Appendix B test vector", async () => {
    expect(await generateCodeChallenge(RFC7636_VERIFIER)).toBe(RFC7636_CHALLENGE)
  })

  it("emits unpadded base64url only", async () => {
    const challenge = await generateCodeChallenge(RFC7636_VERIFIER)
    expect(challenge).toMatch(/^[A-Za-z0-9\-_]+$/)
    expect(challenge.includes("=")).toBe(false)
    expect(challenge.length).toBe(43)
  })

  it("is deterministic for the same verifier", async () => {
    expect(await generateCodeChallenge(RFC7636_VERIFIER)).toBe(await generateCodeChallenge(RFC7636_VERIFIER))
  })

  it("differs for different verifiers", async () => {
    const a = await generateCodeChallenge(generateCodeVerifier())
    const b = await generateCodeChallenge(generateCodeVerifier())
    expect(a).not.toBe(b)
  })

  it("rejects a verifier that is too short to be RFC 7636 compliant", async () => {
    await expect(generateCodeChallenge("tooshort")).rejects.toThrow()
  })

  it("rejects a verifier containing characters outside the unreserved set", async () => {
    await expect(generateCodeChallenge("a".repeat(42) + "+")).rejects.toThrow()
  })

  it("declares the S256 method name", () => {
    expect(CODE_CHALLENGE_METHOD).toBe("S256")
  })
})

describe("generateCodeVerifier", () => {
  it("produces a verifier within the RFC 7636 length range", () => {
    const verifier = generateCodeVerifier()
    expect(verifier.length).toBeGreaterThanOrEqual(43)
    expect(verifier.length).toBeLessThanOrEqual(128)
  })

  it("produces only unreserved characters", () => {
    for (let i = 0; i < 32; i++) {
      expect(generateCodeVerifier()).toMatch(UNRESERVED)
    }
  })

  it("produces a different verifier on every call", () => {
    const seen = new Set<string>()
    for (let i = 0; i < 64; i++) seen.add(generateCodeVerifier())
    expect(seen.size).toBe(64)
  })

  it("honours a larger requested entropy while staying within range", () => {
    const verifier = generateCodeVerifier(96)
    expect(verifier.length).toBe(128)
    expect(verifier).toMatch(UNRESERVED)
  })

  it("rejects an entropy request below the RFC minimum", () => {
    expect(() => generateCodeVerifier(16)).toThrow()
  })

  it("rejects an entropy request above the RFC maximum", () => {
    expect(() => generateCodeVerifier(97)).toThrow()
  })

  it("rejects a non-integer entropy request", () => {
    expect(() => generateCodeVerifier(32.5)).toThrow()
  })
})

describe("isValidCodeVerifier / CodeVerifierSchema", () => {
  it("accepts the RFC 7636 sample verifier", () => {
    expect(isValidCodeVerifier(RFC7636_VERIFIER)).toBe(true)
    expect(CodeVerifierSchema.safeParse(RFC7636_VERIFIER).success).toBe(true)
  })

  it("accepts the full unreserved alphabet at minimum length", () => {
    expect(isValidCodeVerifier("A".repeat(20) + "a0-._~" + "B".repeat(17))).toBe(true)
  })

  it("rejects 42 characters and accepts 43", () => {
    expect(isValidCodeVerifier("a".repeat(42))).toBe(false)
    expect(isValidCodeVerifier("a".repeat(43))).toBe(true)
  })

  it("rejects 129 characters and accepts 128", () => {
    expect(isValidCodeVerifier("a".repeat(128))).toBe(true)
    expect(isValidCodeVerifier("a".repeat(129))).toBe(false)
  })

  it("rejects reserved characters", () => {
    for (const bad of ["+", "/", "=", " ", "%", "|"]) {
      expect(isValidCodeVerifier("a".repeat(42) + bad)).toBe(false)
    }
  })

  it("accepts everything generateCodeVerifier produces", () => {
    for (let i = 0; i < 64; i++) {
      expect(isValidCodeVerifier(generateCodeVerifier())).toBe(true)
    }
  })
})

describe("createPkcePair", () => {
  it("returns a matching verifier/challenge pair with the S256 method", async () => {
    const pair = await createPkcePair()
    expect(pair.codeChallengeMethod).toBe("S256")
    expect(isValidCodeVerifier(pair.codeVerifier)).toBe(true)
    expect(pair.codeChallenge).toBe(await generateCodeChallenge(pair.codeVerifier))
  })

  it("returns a fresh pair on every call", async () => {
    const a = await createPkcePair()
    const b = await createPkcePair()
    expect(a.codeVerifier).not.toBe(b.codeVerifier)
    expect(a.codeChallenge).not.toBe(b.codeChallenge)
  })
})
