import { describe, expect, it } from "bun:test"
import z from "zod"
import vectors from "./policy-url-rule.vectors.json"
import { Policy } from "./policy"
import { PolicyUrlRule } from "./policy-url-rule"

const Vectors = z.strictObject({
  description: z.string(),
  cases: z.array(
    z.strictObject({
      name: z.string(),
      url: z.string(),
      userinfo: z.string().optional(),
      pattern: z.string(),
      action: Policy.Action,
      matches: z.boolean(),
    }),
  ),
  canonical: z.array(
    z.strictObject({ url: z.string(), userinfo: z.string().optional(), canonical: z.string().nullable() }),
  ),
})

const SCHEME_END = "://"

function vectorUrl(vector: { readonly url: string; readonly userinfo?: string }): string {
  if (vector.userinfo === undefined) return vector.url
  const hostStart = vector.url.indexOf(SCHEME_END) + SCHEME_END.length
  if (hostStart < SCHEME_END.length) throw new Error(`A userinfo vector needs a scheme: ${vector.url}`)
  return `${vector.url.slice(0, hostStart)}${vector.userinfo}@${vector.url.slice(hostStart)}`
}

describe("PolicyUrlRule.matches", () => {
  const parsed = Vectors.parse(vectors)

  it("keeps the user name and password cases", () => {
    expect(parsed.cases.filter((vector) => vector.userinfo?.includes(":")).length).toBeGreaterThan(0)
    expect(parsed.canonical.filter((vector) => vector.userinfo?.includes(":")).length).toBeGreaterThan(0)
  })

  it("puts userinfo in front of the host", () => {
    expect(vectorUrl({ url: "https://evil.example/x", userinfo: "u" })).toBe("https://u@evil.example/x")
    expect(vectorUrl({ url: "https://evil.example/x" })).toBe("https://evil.example/x")
    expect(() => vectorUrl({ url: "evil.example/x", userinfo: "u" })).toThrow()
  })

  for (const vector of parsed.cases) {
    it(vector.name, () => {
      expect(PolicyUrlRule.matches(vectorUrl(vector), vector.pattern, vector.action)).toBe(vector.matches)
    })
  }

  for (const vector of parsed.canonical) {
    it(`canonicalises ${vector.url}${vector.userinfo === undefined ? "" : " with userinfo"}`, () => {
      expect(PolicyUrlRule.canonical(vectorUrl(vector)) ?? null).toBe(vector.canonical)
    })
  }
})
