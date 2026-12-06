import { describe, expect, it } from "bun:test"
import { EnrollmentTarget } from "@vindcom/platform-core/enrollment/enrollment-target"

const TOKEN = "egt_3b7d2f64-0c1e-4a8b-9d5f-6e2a1c4b8f90.AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8"
const link = (console: string, token = TOKEN) =>
  `ellmgate://enroll?console=${encodeURIComponent(console)}#token=${token}`

describe("EnrollmentTarget.fromLink", () => {
  it("previews the canonical console and host of a well-formed link without the token", () => {
    const result = EnrollmentTarget.fromLink(link("https://Console.Example.com:8443/admin/"))
    expect(result).toEqual({
      ok: true,
      preview: {
        consoleUrl: "https://console.example.com:8443/admin",
        host: "console.example.com:8443",
        warnings: [],
        target: { kind: "link", link: link("https://Console.Example.com:8443/admin/") },
      },
    })
  })

  it("shows an internationalised host in punycode and warns about it", () => {
    const result = EnrollmentTarget.fromLink(link("https://bücher.example"))
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.preview.host).toBe("xn--bcher-kva.example")
    expect(result.preview.warnings).toEqual(["idn"])
  })

  it("warns about a host that mixes scripts, given in Unicode or in punycode", () => {
    const unicode = EnrollmentTarget.fromLink(link("https://exаmple.com"))
    expect(unicode.ok && unicode.preview.warnings).toEqual(["idn", "mixed_script"])
    if (!unicode.ok) return
    const punycode = EnrollmentTarget.fromLink(link(`https://${unicode.preview.host}`))
    expect(punycode.ok && punycode.preview.host).toBe(unicode.preview.host)
    expect(punycode.ok && punycode.preview.warnings).toEqual(["idn", "mixed_script"])
  })

  it("warns when the console does not use HTTPS", () => {
    const result = EnrollmentTarget.fromLink(link("http://127.0.0.1:5173"))
    expect(result.ok && result.preview.warnings).toEqual(["insecure"])
  })

  it.each([
    ["another scheme", `ellmgate://open-project?console=${encodeURIComponent("https://c.example")}#token=${TOKEN}`],
    ["the token in the query", `ellmgate://enroll?console=${encodeURIComponent("https://c.example")}&token=${TOKEN}`],
    ["no fragment", `ellmgate://enroll?console=${encodeURIComponent("https://c.example")}`],
    ["a second parameter", `ellmgate://enroll?console=${encodeURIComponent("https://c.example")}&x=1#token=${TOKEN}`],
    ["a malformed token", link("https://c.example", "egt_nope")],
    ["a console with a query", link("https://c.example/?a=1")],
    ["a console with user info", link("https://user@c.example")],
    ["a non-web console", link("ftp://c.example")],
    ["control characters", `ellmgate://enroll?console=${encodeURIComponent("https://c.exa\u0007mple")}#token=${TOKEN}`],
  ])("refuses a link with %s", (_name, value) => {
    expect(EnrollmentTarget.fromLink(value)).toEqual({ ok: false, error: "invalid_link" })
  })
})

describe("EnrollmentTarget.fromConsole", () => {
  it("previews a console address and token typed by the user", () => {
    const result = EnrollmentTarget.fromConsole(" https://console.example.com/ ", ` ${TOKEN} `)
    expect(result).toEqual({
      ok: true,
      preview: {
        consoleUrl: "https://console.example.com",
        host: "console.example.com",
        warnings: [],
        target: { kind: "token", consoleUrl: "https://console.example.com", token: TOKEN },
      },
    })
  })

  it("separates a bad console from a bad token", () => {
    expect(EnrollmentTarget.fromConsole("not a url", TOKEN)).toEqual({ ok: false, error: "invalid_console" })
    expect(EnrollmentTarget.fromConsole("https://console.example.com", "egt_x.y")).toEqual({
      ok: false,
      error: "invalid_token",
    })
  })
})

describe("EnrollmentTarget.isEnrollmentLink", () => {
  it("recognises only enrolment links", () => {
    expect(EnrollmentTarget.isEnrollmentLink(link("https://c.example"))).toBe(true)
    expect(EnrollmentTarget.isEnrollmentLink("ellmgate://open-project?directory=/a")).toBe(false)
    expect(EnrollmentTarget.isEnrollmentLink("ELLMGATE://enroll?console=x")).toBe(false)
  })
})

describe("EnrollmentTarget.formatFingerprint", () => {
  it("groups a fingerprint in fours and refuses anything else", () => {
    expect(EnrollmentTarget.formatFingerprint("0123456789abcdef0123456789abcdef")).toBe(
      "0123 4567 89ab cdef 0123 4567 89ab cdef",
    )
    expect(EnrollmentTarget.formatFingerprint("0123")).toBeNull()
    expect(EnrollmentTarget.formatFingerprint("0123456789ABCDEF0123456789ABCDEF")).toBeNull()
  })
})

describe("EnrollmentTarget.decodePunycodeLabel", () => {
  it("decodes RFC 3492 labels and refuses malformed ones", () => {
    expect(EnrollmentTarget.decodePunycodeLabel("bcher-kva")).toBe("bücher")
    expect(EnrollmentTarget.decodePunycodeLabel("mnchen-3ya")).toBe("münchen")
    expect(EnrollmentTarget.decodePunycodeLabel("-> $1.00 <--")).toBe("-> $1.00 <-")
    expect(EnrollmentTarget.decodePunycodeLabel("99999999999999")).toBeNull()
    expect(EnrollmentTarget.decodePunycodeLabel("ü-x")).toBeNull()
  })
})
