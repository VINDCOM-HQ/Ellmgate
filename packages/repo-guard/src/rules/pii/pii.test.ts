import { describe, expect, it } from "bun:test"
import { joinParts, lines, runRule, testConfig } from "../../testing/helpers"
import { cardHits, hasCardIin, luhnValid } from "./cards"
import { emailHits, ipv4Hits, ipv6Hits, phoneHits, userPathHits } from "./contacts"
import { imageMetadataProblems } from "./image"
import { ibanValid, medicareValid, nationalIdHits, tfnValid } from "./national"

function withCheckDigit(body: string): string {
  const digit = [...Array(10).keys()].find((candidate) => luhnValid(`${body}${candidate}`))
  return `${body}${digit ?? 0}`
}

const settings = testConfig().pii

describe("Luhn and IIN", () => {
  it("accepts valid numbers and rejects altered ones", () => {
    const pan = withCheckDigit("453201511283036")
    expect(luhnValid(pan)).toBe(true)
    expect(luhnValid(`${pan.slice(0, -1)}${(Number(pan.at(-1)) + 1) % 10}`)).toBe(false)
    expect(luhnValid("12ab")).toBe(false)
  })

  it("recognises card IIN ranges", () => {
    expect(hasCardIin(withCheckDigit("453201511283036"))).toBe(true)
    expect(hasCardIin(withCheckDigit("222100000000000"))).toBe(true)
    expect(hasCardIin(withCheckDigit("123456789012345"))).toBe(false)
  })
})

describe("card numbers", () => {
  it("flags a Luhn-valid PAN with spaces or dashes", () => {
    const pan = withCheckDigit("453201511283036")
    const spaced = pan.replace(/(\d{4})(?=\d)/g, "$1 ")
    expect(cardHits(`card ${spaced} on file`, new Set())).toHaveLength(1)
    expect(cardHits(`card ${pan.replace(/(\d{4})(?=\d)/g, "$1-")}`, new Set())).toHaveLength(1)
  })

  it("does not flag published test PANs, Luhn failures or long ids", () => {
    const known = new Set(settings.testPans)
    expect(cardHits("use 4111 1111 1111 1111 in tests", known)).toEqual([])
    expect(cardHits("order 4532015112830367", known)).toHaveLength(luhnValid("4532015112830367") ? 1 : 0)
    expect(cardHits("id 4532015112830361x", known)).toEqual([])
    expect(cardHits("v1.4532015112830366", known)).toEqual([])
  })

  it("flags magnetic stripe track data", () => {
    const track = joinParts(";", withCheckDigit("453201511283036"), "=", "2512", "1010000000?")
    expect(cardHits(track, new Set()).some((hit) => hit.message.includes("track"))).toBe(true)
  })

  it("redacts the value in rule findings", () => {
    const found = runRule("pii", "src/a.ts", `const pan = "${withCheckDigit("453201511283036")}"\n`)
    expect(lines(found)).toEqual([1])
    expect(found[0]?.display).toBe("")
  })
})

describe("emails", () => {
  it("allows reserved domains, the support address and noreply forms", () => {
    const text = "a@example.com b@test.example.org support@vindcom.com.au git@github.com x@y.test logo@2x.png"
    expect(emailHits(text, settings)).toEqual([])
  })

  it("flags other addresses and skips commit trailers", () => {
    const address = joinParts("jane.citizen", "@", "corp-mail", ".io")
    expect(emailHits(`contact ${address}`, settings)).toHaveLength(1)
    expect(emailHits(`Co-authored-by: Jane <${address}>`, settings)).toEqual([])
  })
})

describe("phones", () => {
  it("flags AU and E.164 numbers", () => {
    expect(phoneHits(joinParts("call 04", "12 345 678"))).toHaveLength(1)
    expect(phoneHits(joinParts("call +44", "2079460123"))).toHaveLength(1)
  })

  it("allows ACMA and 555 fictional ranges and SVG path data", () => {
    expect(phoneHits("call 02 5550 1234 or 0491 570 156 or +1 202 555 0123")).toEqual([])
    expect(phoneHits('<path d="M0412345678 0" />')).toEqual([])
  })
})

describe("network addresses", () => {
  it("flags public IPv4 and IPv6 but not reserved, private or resolver addresses", () => {
    expect(ipv4Hits(joinParts("host 52.", "14.33.7"))).toHaveLength(1)
    expect(
      ipv4Hits("10.0.0.1 192.168.1.1 192.0.2.10 198.51.100.4 203.0.113.9 127.0.0.1 8.8.8.8 1.1.1.1 1.0.0.0"),
    ).toEqual([])
    expect(ipv6Hits(joinParts("addr 2a00:1450:", "4009:81f::200e"))).toHaveLength(1)
    expect(ipv6Hits("2001:db8::1 2001:4860:4860::8888 fe80::1")).toEqual([])
  })

  it("skips addresses in test files", () => {
    expect(runRule("pii", "src/a.test.ts", joinParts("const ip = '52.", "14.33.7'\n"))).toEqual([])
  })
})

describe("user paths", () => {
  it("flags real-looking user names and allows placeholders", () => {
    expect(userPathHits(joinParts("C:\\Users\\", "mjohnston\\repo"), settings.safeUsers)).toHaveLength(1)
    expect(userPathHits("/home/runner/work /Users/<you>/x C:\\Users\\USERNAME\\x", settings.safeUsers)).toEqual([])
  })
})

describe("national identifiers", () => {
  it("validates TFN, Medicare and IBAN checksums", () => {
    expect(tfnValid(joinParts("1234", "56782"))).toBe(true)
    expect(tfnValid(joinParts("1234", "56789"))).toBe(false)
    expect(medicareValid(joinParts("21234", "56701"))).toBe(true)
    expect(medicareValid(joinParts("21234", "56711"))).toBe(false)
    expect(ibanValid("GB82WEST12345698765432")).toBe(true)
    expect(ibanValid("GB82WEST12345698765433")).toBe(false)
  })

  it("flags identifiers only near a keyword", () => {
    expect(nationalIdHits(joinParts("TFN: 123", " 456 782"), new Set())).toHaveLength(1)
    expect(nationalIdHits("order 123 456 782", new Set())).toEqual([])
    expect(nationalIdHits(joinParts("Medicare card 2123", " 45670 1"), new Set())).toHaveLength(1)
    expect(nationalIdHits(joinParts("IBAN DE89 3704", " 0044 0532 0130 00"), new Set())).toHaveLength(1)
    expect(nationalIdHits("IBAN DE89 3704 0044 0532 0130 00", new Set(settings.testIbans))).toEqual([])
  })
})

describe("image metadata", () => {
  function jpegWithTags(tags: readonly number[]): Uint8Array {
    const header = [0xff, 0xd8, 0xff, 0xe1, 0x00, 0x00, ...new TextEncoder().encode("Exif"), 0, 0]
    const tiff = [0x49, 0x49, 42, 0, 8, 0, 0, 0, tags.length, 0]
    const entries = tags.flatMap((tag) => [tag & 0xff, tag >> 8, 4, 0, 1, 0, 0, 0, 0, 0, 0, 0])
    return new Uint8Array([...header, ...tiff, ...entries, 0, 0, 0, 0])
  }

  it("flags EXIF GPS and artist tags", () => {
    expect(imageMetadataProblems(jpegWithTags([0x0110, 0x8825]))).toEqual(["EXIF GPS location"])
    expect(imageMetadataProblems(jpegWithTags([0x013b]))).toEqual(["EXIF artist name"])
    expect(imageMetadataProblems(jpegWithTags([0x0110]))).toEqual([])
  })

  it("flags XMP creators and user paths", () => {
    const xmp = new TextEncoder().encode("<x:xmpmeta><dc:creator>Someone</dc:creator></x:xmpmeta>")
    expect(imageMetadataProblems(new Uint8Array([0x89, 0x50, ...xmp]))).toHaveLength(1)
  })

  it("reports metadata as a file-level finding", () => {
    expect(lines(runRule("pii", "assets/photo.jpg", jpegWithTags([0x8825])))).toEqual([0])
  })
})
