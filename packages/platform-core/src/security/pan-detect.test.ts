import { describe, expect, it } from "bun:test"
import { PanDetect } from "./pan-detect"

const TEST_PANS = ["4111111111111111", "5555555555554444", "378282246310005", "6011111111111117", "2223003122003222"]

describe("PanDetect.isLikelyPan", () => {
  for (const pan of TEST_PANS) {
    it(`flags the well-known test card ${pan.slice(0, 4)}…`, () => {
      expect(PanDetect.isLikelyPan(pan)).toBe(true)
    })
  }

  it("does not flag a number that fails the Luhn check", () => {
    expect(PanDetect.isLikelyPan("4111111111111112")).toBe(false)
  })

  it("does not flag Luhn-valid numbers without a card issuer prefix", () => {
    expect(PanDetect.isLikelyPan("1000000000000008")).toBe(false)
    expect(PanDetect.isLikelyPan("9000000000000008")).toBe(false)
  })

  it("accepts consistent spaces or hyphens and refuses a mix", () => {
    expect(PanDetect.isLikelyPan("4111 1111 1111 1111")).toBe(true)
    expect(PanDetect.isLikelyPan("4111-1111-1111-1111")).toBe(true)
    expect(PanDetect.isLikelyPan("4111 1111-1111 1111")).toBe(false)
  })

  it("only considers 13 to 19 digits", () => {
    expect(PanDetect.isLikelyPan("411111111111")).toBe(false)
    expect(PanDetect.isLikelyPan("41111111111111111111")).toBe(false)
  })
})

describe("PanDetect.redact", () => {
  it("redacts card numbers inside free text", () => {
    expect(PanDetect.redact("card 4111111111111111 declined")).toBe("card [REDACTED:payment_card_number] declined")
    expect(PanDetect.redact("amex 3782 822463 10005!")).toBe("amex [REDACTED:payment_card_number]!")
    expect(PanDetect.redact("amex 378282246310005!")).toBe("amex [REDACTED:payment_card_number]!")
    expect(PanDetect.redact("mc=5555-5555-5555-4444")).toBe("mc=[REDACTED:payment_card_number]")
  })

  it("leaves a non-Luhn number, timestamps and identifiers alone", () => {
    const text = "id 4111111111111112 at 1731456000000 order 20261113000001234"
    expect(PanDetect.redact(text)).toBe(text)
  })

  it("does not cut a card-shaped run out of a longer token", () => {
    const text = "ref ab4111111111111111cd and 94111111111111111"
    expect(PanDetect.redact(text)).toBe(text)
  })

  it("redacts track 2 data as one span", () => {
    expect(PanDetect.redact("swipe ;4111111111111111=29121011000012345678? ok")).toBe("swipe [REDACTED:card_track2] ok")
  })

  it("redacts track 1 data as one span", () => {
    expect(PanDetect.redact("t1 %B4111111111111111^DOE/JANE^2912101100001234567? ok")).toBe(
      "t1 [REDACTED:card_track1] ok",
    )
  })

  it("returns short text unchanged without scanning", () => {
    expect(PanDetect.scan("4111")).toEqual([])
  })
})
