import { describe, expect, test } from "bun:test"
import { fillTemplate, type KitStrings } from "@ellmgate-ai/ui/providers/kit-strings"
import { strings as english } from "@ellmgate-ai/ui/locales/en"
import { strings as polish } from "@ellmgate-ai/ui/locales/pl"
import { questionSubtitle } from "./session-prompt-helpers"

function stringsFor(locale: string, catalogue: Readonly<Record<string, string>>): KitStrings {
  return { locale: () => locale, t: (key, params) => fillTemplate(catalogue[key] ?? key, params) }
}

describe("questionSubtitle", () => {
  test("returns empty for zero", () => {
    expect(questionSubtitle(0, stringsFor("en", english))).toBe("")
  })

  test("uses the singular form for one question", () => {
    expect(questionSubtitle(1, stringsFor("en", english))).toBe("1 question")
  })

  test("uses the plural form for several questions", () => {
    expect(questionSubtitle(3, stringsFor("en", english))).toBe("3 questions")
  })

  test("follows the plural categories of the active locale", () => {
    const strings = stringsFor("pl", polish)
    expect([2, 5].map((count) => questionSubtitle(count, strings))).toEqual(["2 pytania", "5 pytań"])
  })
})
