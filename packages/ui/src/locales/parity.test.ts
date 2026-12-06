import { describe, expect, test } from "bun:test"
import { strings as en } from "./en"
import { strings as ar } from "./ar"
import { strings as bs } from "./bs"
import { strings as da } from "./da"
import { strings as de } from "./de"
import { strings as es } from "./es"
import { strings as fr } from "./fr"
import { strings as ja } from "./ja"
import { strings as ko } from "./ko"
import { strings as nb } from "./nb"
import { strings as pl } from "./pl"
import { strings as ptBr } from "./pt-BR"
import { strings as ru } from "./ru"
import { strings as th } from "./th"
import { strings as zhHans } from "./zh-Hans"
import { strings as zhHant } from "./zh-Hant"

type Catalogue = Record<string, string>

const locales: Record<string, Catalogue> = {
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

const SLOT = /{{\s*([^}]+?)\s*}}/g
const slotsOf = (value: string) => [...value.matchAll(SLOT)].map((match) => match[1]).sort()

describe("kit string catalogues", () => {
  test("every key lives under the kit namespace", () => {
    expect(Object.keys(en).filter((key) => !key.startsWith("kit."))).toEqual([])
  })

  for (const [code, locale] of Object.entries(locales)) {
    test(`${code} has exactly the English keys and template slots`, () => {
      expect(Object.keys(locale).sort()).toEqual(Object.keys(en).sort())
      const english: Catalogue = en
      for (const [key, value] of Object.entries(english)) expect(slotsOf(locale[key] ?? "")).toEqual(slotsOf(value))
    })
  }
})
