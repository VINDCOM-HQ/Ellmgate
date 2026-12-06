import { describe, expect, it } from "bun:test"
import { catalogFor } from "../src/l10n/catalog"
import { isLocale, localeForTag, localeForTags, storedLocale, SUPPORTED_LOCALES } from "../src/l10n/locales"
import { messages } from "../src/l10n/messages/en"

describe("desktop locale matching", () => {
  it("maps language tags to the shipped locales", () => {
    expect(localeForTag("zh-Hant-TW")).toBe("zh-Hant")
    expect(localeForTag("zh-CN")).toBe("zh-Hans")
    expect(localeForTag("nb-NO")).toBe("nb")
    expect(localeForTag("nn")).toBe("nb")
    expect(localeForTag("pt-PT")).toBe("pt-BR")
    expect(localeForTag("de-AT")).toBe("de")
    expect(localeForTag("th")).toBeUndefined()
  })

  it("takes the first tag that matches and falls back to English", () => {
    expect(localeForTags(["fi", "", "ja-JP", "de"])).toBe("ja")
    expect(localeForTags(["en-AU", "fr"])).toBe("fr")
    expect(localeForTags(["fi"])).toBe("en")
  })

  it("reads a saved language as a code or a record", () => {
    expect(storedLocale("bs")).toBe("bs")
    expect(storedLocale({ locale: "ko" })).toBe("ko")
    expect(storedLocale({ locale: "th" })).toBeUndefined()
    expect(storedLocale(["en"])).toBeUndefined()
    expect(storedLocale(null)).toBeUndefined()
    expect(isLocale("zh-Hant")).toBe(true)
    expect(isLocale("zht")).toBe(false)
    for (const code of SUPPORTED_LOCALES) expect(Intl.getCanonicalLocales(code)).toEqual([code])
  })
})

describe("desktop catalog", () => {
  it("overlays each locale on the English strings", () => {
    for (const locale of SUPPORTED_LOCALES) {
      const catalog = catalogFor(locale)
      expect(Object.keys(catalog).length).toBe(Object.keys(catalogFor("en")).length)
    }
    expect(catalogFor("de")["desktop.dialog.chooseSaveLocation"]).toBe("Speicherort auswählen")
    expect(catalogFor("de")["desktop.enrollment.title"]).toBe(messages["desktop.enrollment.title"])
  })

  it("translates every native menu and dialog label in each shipped locale", () => {
    const shellKeys = Object.keys(messages).filter(
      (key) =>
        key.startsWith("desktop.menubar.") || key.startsWith("desktop.dialog.") || key.startsWith("desktop.notice."),
    )
    expect(shellKeys.length).toBe(25)
    for (const locale of SUPPORTED_LOCALES.filter((code) => code !== "en")) {
      const catalog: Readonly<Record<string, string>> = catalogFor(locale)
      const english: Readonly<Record<string, string>> = messages
      expect(shellKeys.filter((key) => catalog[key] === english[key])).toEqual([])
    }
  })

  it("keeps the desktop strings under the desktop namespace", () => {
    expect(Object.keys(messages).filter((key) => !key.startsWith("desktop."))).toEqual([])
  })
})

describe("boot failure message", () => {
  it("names the missing #root element in every shipped locale", () => {
    for (const locale of SUPPORTED_LOCALES) {
      const catalog: Readonly<Record<string, string>> = catalogFor(locale)
      expect(catalog["failure.boot.rootElementMissing"]).toContain("#root")
      expect(Object.keys(catalog).filter((key) => key.startsWith("failure.boot."))).toEqual([
        "failure.boot.rootElementMissing",
      ])
    }
  })

  it("is the message the launcher throws", async () => {
    const source = await Bun.file(new URL("../src/launch.tsx", import.meta.url)).text()
    expect(source).toContain('t("failure.boot.rootElementMissing")')
  })
})
