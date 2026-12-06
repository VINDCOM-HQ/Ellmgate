import { describe, expect, it } from "bun:test"
import {
  classifyLookupHost,
  hostSuffixes,
  isEqualOrUnder,
  lookupSuffixes,
  normaliseEntryDomain,
  normaliseLookupHost,
  stripWww,
  toAsciiHostname,
} from "./host"

describe("toAsciiHostname", () => {
  it("lower-cases and strips trailing dots and whitespace", () => {
    expect(toAsciiHostname("  Example.COM.. ")).toBe("example.com")
  })

  it("converts unicode labels to punycode with UTS-46 non-transitional processing", () => {
    expect(toAsciiHostname("bücher.de")).toBe("xn--bcher-kva.de")
    expect(toAsciiHostname("BÜCHER.de")).toBe("xn--bcher-kva.de")
    expect(toAsciiHostname("faß.de")).toBe("xn--fa-hia.de")
    expect(toAsciiHostname("münchen.de")).toBe("xn--mnchen-3ya.de")
  })

  it("rejects IPv4 and IPv6 addresses", () => {
    expect(toAsciiHostname("1.2.3.4")).toBeNull()
    expect(toAsciiHostname("0x7f.1")).toBeNull()
    expect(toAsciiHostname("[::1]")).toBeNull()
    expect(toAsciiHostname("::1")).toBeNull()
  })

  it("rejects schemes, paths, ports, credentials and wildcards", () => {
    expect(toAsciiHostname("https://example.com")).toBeNull()
    expect(toAsciiHostname("example.com/path")).toBeNull()
    expect(toAsciiHostname("example.com:443")).toBeNull()
    expect(toAsciiHostname("user@example.com")).toBeNull()
    expect(toAsciiHostname("*.example.com")).toBeNull()
    expect(toAsciiHostname("exa mple.com")).toBeNull()
    expect(toAsciiHostname("example.com\u0000")).toBeNull()
    expect(toAsciiHostname("ex%61mple.com")).toBeNull()
  })

  it("rejects invalid labels", () => {
    expect(toAsciiHostname("under_score.example")).toBeNull()
    expect(toAsciiHostname("-leading.example")).toBeNull()
    expect(toAsciiHostname("trailing-.example")).toBeNull()
    expect(toAsciiHostname("empty..example")).toBeNull()
    expect(toAsciiHostname(`${"a".repeat(64)}.example`)).toBeNull()
    expect(toAsciiHostname(`${"a.".repeat(127)}com`)).toBeNull()
    expect(toAsciiHostname("")).toBeNull()
  })

  it("accepts a single label", () => {
    expect(toAsciiHostname("xxx")).toBe("xxx")
  })
})

describe("normaliseLookupHost", () => {
  it("strips one leading www label", () => {
    expect(normaliseLookupHost("www.example.com")).toBe("example.com")
    expect(normaliseLookupHost("www.www.example.com")).toBe("www.example.com")
  })

  it("keeps www when it is followed only by a top-level domain", () => {
    expect(normaliseLookupHost("www.com")).toBe("www.com")
    expect(stripWww("www.com")).toBe("www.com")
  })
})

describe("normaliseEntryDomain", () => {
  it("requires at least two labels", () => {
    expect(normaliseEntryDomain("xxx")).toBeNull()
    expect(normaliseEntryDomain("example.com")).toBe("example.com")
  })

  it("normalises www and case", () => {
    expect(normaliseEntryDomain("WWW.Example.Com")).toBe("example.com")
  })
})

describe("suffix helpers", () => {
  it("lists every suffix down to the top-level domain", () => {
    expect(hostSuffixes("a.b.example.com")).toEqual(["a.b.example.com", "b.example.com", "example.com", "com"])
  })

  it("matches equal and descendant hosts but not lookalikes", () => {
    expect(isEqualOrUnder("example.com", "example.com")).toBe(true)
    expect(isEqualOrUnder("a.example.com", "example.com")).toBe(true)
    expect(isEqualOrUnder("notexample.com", "example.com")).toBe(false)
  })
})

describe("classifyLookupHost", () => {
  it("keeps hosts with underscore and edge hyphen labels that resolvers accept", () => {
    const cases: readonly (readonly [string, string])[] = [
      ["x_y.Example.com.", "x_y.example.com"],
      ["-x.example.com", "-x.example.com"],
      ["x-.example.com", "x-.example.com"],
      ["www._a.example.com", "_a.example.com"],
      ["bücher_x.de", "xn--bcher_x-n2a.de"],
      ["example.com", "example.com"],
    ]
    for (const [input, name] of cases) {
      expect({ input, host: classifyLookupHost(input) }).toEqual({ input, host: { kind: "name", name } })
    }
  })

  it("separates addresses from unrecognised hosts", () => {
    for (const input of ["1.2.3.4", "0x7f.1", "[::1]", "::1", "::ffff:8.8.8.8"]) {
      expect({ input, kind: classifyLookupHost(input).kind }).toEqual({ input, kind: "address" })
    }
    const unrecognised = [
      "",
      ".",
      "bad host.test",
      "a..b.example",
      "example.com/path",
      "user@example.com",
      "ex%61mple.com",
      `${"a".repeat(64)}.example`,
    ]
    for (const input of unrecognised) {
      expect({ input, kind: classifyLookupHost(input).kind }).toEqual({ input, kind: "unrecognised" })
    }
  })

  it("walks only the suffixes that can be pack entries", () => {
    expect(lookupSuffixes("a.x_y.-b.shop.example")).toEqual(["shop.example", "example"])
    expect(lookupSuffixes("a.shop.example")).toEqual(["a.shop.example", "shop.example", "example"])
  })
})
