import { describe, expect, test } from "bun:test"
import { dict as en } from "./en"
import { dict as ar } from "./ar"
import { dict as bs } from "./bs"
import { dict as da } from "./da"
import { dict as de } from "./de"
import { dict as es } from "./es"
import { dict as fr } from "./fr"
import { dict as ja } from "./ja"
import { dict as ko } from "./ko"
import { dict as nb } from "./nb"
import { dict as pl } from "./pl"
import { dict as ptBr } from "./pt-BR"
import { dict as ru } from "./ru"
import { dict as th } from "./th"
import { dict as zhHans } from "./zh-Hans"
import { dict as zhHant } from "./zh-Hant"
import { strings as uiEn } from "@ellmgate-ai/ui/locales/en"
import { strings as uiAr } from "@ellmgate-ai/ui/locales/ar"
import { strings as uiBs } from "@ellmgate-ai/ui/locales/bs"
import { strings as uiDa } from "@ellmgate-ai/ui/locales/da"
import { strings as uiDe } from "@ellmgate-ai/ui/locales/de"
import { strings as uiEs } from "@ellmgate-ai/ui/locales/es"
import { strings as uiFr } from "@ellmgate-ai/ui/locales/fr"
import { strings as uiJa } from "@ellmgate-ai/ui/locales/ja"
import { strings as uiKo } from "@ellmgate-ai/ui/locales/ko"
import { strings as uiNb } from "@ellmgate-ai/ui/locales/nb"
import { strings as uiPl } from "@ellmgate-ai/ui/locales/pl"
import { strings as uiPtBr } from "@ellmgate-ai/ui/locales/pt-BR"
import { strings as uiRu } from "@ellmgate-ai/ui/locales/ru"
import { strings as uiTh } from "@ellmgate-ai/ui/locales/th"
import { strings as uiZhHans } from "@ellmgate-ai/ui/locales/zh-Hans"
import { strings as uiZhHant } from "@ellmgate-ai/ui/locales/zh-Hant"
import { LOCALES } from "../context/locale/locales"

type Catalogue = Record<string, string>

const desktop: Record<string, Catalogue> = {
  ar,
  bs,
  da,
  de,
  es,
  fr,
  ja,
  ko,
  nb,
  pl,
  "pt-BR": ptBr,
  ru,
  th,
  "zh-Hans": zhHans,
  "zh-Hant": zhHant,
}

const kit: Record<string, Catalogue> = {
  ar: uiAr,
  bs: uiBs,
  da: uiDa,
  de: uiDe,
  es: uiEs,
  fr: uiFr,
  ja: uiJa,
  ko: uiKo,
  nb: uiNb,
  pl: uiPl,
  "pt-BR": uiPtBr,
  ru: uiRu,
  th: uiTh,
  "zh-Hans": uiZhHans,
  "zh-Hant": uiZhHant,
}

const english: Catalogue = en
const SLOT = /{{\s*([^}]+?)\s*}}/g
const slotsOf = (value: string) => [...value.matchAll(SLOT)].map((match) => match[1]).sort()
const sortedKeys = (catalogue: Catalogue) => Object.keys(catalogue).sort()

function expectParity(reference: Catalogue, locale: Catalogue) {
  expect(sortedKeys(locale)).toEqual(sortedKeys(reference))
  for (const [key, value] of Object.entries(reference)) {
    expect(typeof locale[key]).toBe("string")
    expect(slotsOf(locale[key] ?? "")).toEqual(slotsOf(value))
  }
}

describe("i18n parity", () => {
  test("every supported locale except English has a desktop and a kit catalogue", () => {
    const expected = LOCALES.filter((code) => code !== "en").sort()
    expect(Object.keys(desktop).sort()).toEqual(expected)
    expect(Object.keys(kit).sort()).toEqual(expected)
  })

  test("each desktop catalogue has exactly the English keys and the same template slots", () => {
    for (const locale of Object.values(desktop)) expectParity(en, locale)
  })

  test("each kit catalogue has exactly the English keys and the same template slots", () => {
    for (const locale of Object.values(kit)) expectParity(uiEn, locale)
  })

  test("desktop and kit keys never collide when merged", () => {
    expect(Object.keys(uiEn).filter((key) => key in en)).toEqual([])
  })

  test("every language has a display name", () => {
    for (const code of LOCALES) expect(english[`languages.${code}.name`]?.length ?? 0).toBeGreaterThan(0)
  })
})
