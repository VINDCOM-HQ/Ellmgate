import { describe, expect, test } from "bun:test"
import { strings as bs } from "../locales/bs"
import { strings as en } from "../locales/en"
import { strings as pl } from "../locales/pl"
import { strings as ru } from "../locales/ru"
import { countForm, countLabel, fillTemplate, type KitStrings } from "./kit-strings"

function stringsFor(locale: string, catalogue: Readonly<Record<string, string>>): KitStrings {
  return { locale: () => locale, t: (key, params) => fillTemplate(catalogue[key] ?? key, params) }
}

const files = (locale: string, catalogue: Readonly<Record<string, string>>, counts: readonly number[]) =>
  counts.map((count) => countLabel(stringsFor(locale, catalogue), "file", count))

const questions = (locale: string, catalogue: Readonly<Record<string, string>>, counts: readonly number[]) =>
  counts.map((count) => countLabel(stringsFor(locale, catalogue), "question", count))

describe("countForm", () => {
  test("follows the CLDR categories of the locale", () => {
    expect([1, 2, 5, 22, 25].map((count) => countForm("pl", count))).toEqual(["one", "few", "many", "few", "many"])
    expect([1, 3, 11, 21, 0].map((count) => countForm("ru", count))).toEqual(["one", "few", "many", "one", "many"])
    expect([1, 4, 5, 21, 12].map((count) => countForm("bs", count))).toEqual(["one", "few", "other", "one", "other"])
    expect([1, 2].map((count) => countForm("en", count))).toEqual(["one", "other"])
  })

  test("folds categories the catalogues do not carry into other", () => {
    expect([0, 2].map((count) => countForm("ar", count))).toEqual(["other", "other"])
  })
})

describe("countLabel", () => {
  test("English keeps the singular and plural forms", () => {
    expect(files("en", en, [1, 2])).toEqual(["1 file", "2 files"])
    expect(questions("en", en, [1, 7])).toEqual(["1 question", "7 questions"])
  })

  test("Polish picks one, few and many", () => {
    expect(files("pl", pl, [1, 2, 5, 22, 25])).toEqual(["1 plik", "2 pliki", "5 plików", "22 pliki", "25 plików"])
    expect(questions("pl", pl, [1, 3, 12])).toEqual(["1 pytanie", "3 pytania", "12 pytań"])
  })

  test("Russian picks one, few and many", () => {
    expect(files("ru", ru, [1, 3, 5, 21, 11])).toEqual(["1 файл", "3 файла", "5 файлов", "21 файл", "11 файлов"])
    expect(questions("ru", ru, [1, 2, 6])).toEqual(["1 вопрос", "2 вопроса", "6 вопросов"])
  })

  test("Bosnian picks one, few and other", () => {
    expect(files("bs", bs, [1, 2, 5, 21, 13])).toEqual([
      "1 datoteka",
      "2 datoteke",
      "5 datoteka",
      "21 datoteka",
      "13 datoteka",
    ])
    expect(questions("bs", bs, [1, 4, 5])).toEqual(["1 pitanje", "4 pitanja", "5 pitanja"])
  })
})
