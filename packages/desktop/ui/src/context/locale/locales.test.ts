import { describe, expect, test } from "bun:test"
import { isLocale, localeForTag, LOCALE_CODES, LOCALES, pickLocale } from "./locales"

describe("locale detection", () => {
  test("maps Chinese variants to BCP 47 script codes", () => {
    expect(localeForTag("zh-CN")).toBe("zh-Hans")
    expect(localeForTag("zh-Hans")).toBe("zh-Hans")
    expect(localeForTag("zh-Hant-TW")).toBe("zh-Hant")
    expect(localeForTag("zh-TW")).toBe("zh-Hant")
  })

  test("maps Norwegian and Portuguese families to BCP 47 codes", () => {
    expect(localeForTag("nb-NO")).toBe("nb")
    expect(localeForTag("nn")).toBe("nb")
    expect(localeForTag("pt-PT")).toBe("pt-BR")
  })

  test("every code is a valid BCP 47 tag and the old codes are gone", () => {
    for (const code of LOCALE_CODES) expect(Intl.getCanonicalLocales(code)).toEqual([code])
    for (const old of ["zh", "zht", "br", "no"]) expect(isLocale(old)).toBe(false)
  })

  test("returns undefined for unsupported tags", () => {
    expect(localeForTag("it-IT")).toBeUndefined()
  })

  test("pickLocale takes the first supported tag and falls back to English", () => {
    expect(pickLocale(["it", "de-AT", "fr"])).toBe("de")
    expect(pickLocale(["it", undefined])).toBe("en")
    expect(pickLocale([])).toBe("en")
  })

  test("isLocale guards stored values", () => {
    expect(isLocale("ja")).toBe(true)
    expect(isLocale("xx")).toBe(false)
    expect(isLocale(undefined)).toBe(false)
  })

  test("the display list covers every locale once", () => {
    expect([...LOCALES].sort()).toEqual([...LOCALE_CODES].sort())
  })
})
