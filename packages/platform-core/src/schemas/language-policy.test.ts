import { describe, expect, it } from "bun:test"
import { LanguagePolicy } from "./language-policy"
import fixtures from "./language-policy-fixtures.json"

function asPolicy(value: unknown): LanguagePolicy.Managed {
  return LanguagePolicy.Managed.parse(value)
}

function cleanInChunks(policy: LanguagePolicy.Managed, chunks: readonly string[]): string {
  const cleaner = LanguagePolicy.createStreamCleaner(policy)
  return chunks.map((chunk) => cleaner.push(chunk)).join("") + cleaner.finish()
}

describe("language policy fixtures: prompt blocks", () => {
  for (const testCase of fixtures.promptBlocks) {
    it(testCase.name, () => {
      expect(LanguagePolicy.toSystemPromptBlock(asPolicy(testCase.policy))).toBe(testCase.block)
    })
  }

  it("never resolves a tag or character through the object prototype", () => {
    const block = LanguagePolicy.toSystemPromptBlock({
      ...LanguagePolicy.DEFAULTS,
      enabled: true,
      language: "valueOf",
      forbiddenCharacters: ["toString", "__proto__"],
    })
    expect(block).not.toContain("function")
    expect(block).not.toContain("[object")
    expect(LanguagePolicy.describeLanguage("constructor")).toBe("constructor")
    expect(LanguagePolicy.characterLabel("valueOf")).not.toContain("function")
    expect(LanguagePolicy.describeSpelling(undefined, "en-constructor")).toBe("the locale's standard")
  })

  it("renders nothing for an undefined policy", () => {
    expect(LanguagePolicy.toSystemPromptBlock(undefined)).toBe("")
  })
})

describe("language policy fixtures: clean-up", () => {
  for (const testCase of fixtures.cleanup) {
    const policy = asPolicy(testCase.policy)

    it(`${testCase.name}: whole text`, () => {
      expect(LanguagePolicy.cleanText(policy, testCase.input)).toBe(testCase.output)
    })

    it(`${testCase.name}: every two-way split`, () => {
      const units = testCase.input.length
      const mismatches = Array.from({ length: units + 1 }, (_, index) => index).filter(
        (index) =>
          cleanInChunks(policy, [testCase.input.slice(0, index), testCase.input.slice(index)]) !== testCase.output,
      )
      expect(mismatches).toEqual([])
    })
  }

  for (const testCase of fixtures.chunked) {
    const policy = asPolicy(testCase.policy)

    it(`${testCase.name}: given chunks`, () => {
      expect(cleanInChunks(policy, testCase.chunks)).toBe(testCase.output)
    })

    it(`${testCase.name}: matches the whole-text result`, () => {
      expect(LanguagePolicy.cleanText(policy, testCase.chunks.join(""))).toBe(testCase.output)
    })
  }

  it("covers every behaviour the gateway must match", () => {
    const names = new Set([...fixtures.cleanup, ...fixtures.chunked].map((testCase) => testCase.name))
    const required = [
      "em_dash_between_words",
      "em_dash_spaced",
      "en_dash",
      "ellipsis",
      "smart_double_quotes",
      "smart_single_quotes_and_apostrophes",
      "custom_character_deleted_with_spaces",
      "prose_before_and_after_fence",
      "inline_code_untouched",
      "fence_with_info_string",
      "tilde_fence",
      "unterminated_fence_left_untouched",
      "nested_backticks_in_double_backtick_span",
      "chunks_split_fence_markers",
      "disabled_policy_no_change",
    ]
    expect(required.filter((name) => !names.has(name))).toEqual([])
  })
})

describe("language policy clean-up: streaming details", () => {
  const policy: LanguagePolicy.Managed = {
    ...LanguagePolicy.DEFAULTS,
    enabled: true,
    forbiddenCharacters: ["—", "\u{1F600}"],
  }

  it("holds a split surrogate pair until the next chunk", () => {
    const text = "smile \u{1F600} now—ok"
    const index = text.indexOf("\u{1F600}") + 1
    expect(cleanInChunks(policy, [text.slice(0, index), text.slice(index)])).toBe("smile now - ok")
  })

  it("is reusable after finish", () => {
    const cleaner = LanguagePolicy.createStreamCleaner(policy)
    const first = cleaner.push("a—") + cleaner.finish()
    const second = cleaner.push("```\n—") + cleaner.finish()
    const third = cleaner.push("b—c") + cleaner.finish()
    expect([first, second, third]).toEqual(["a -", "```\n—", "b - c"])
  })

  it("passes text through when disabled", () => {
    const cleaner = LanguagePolicy.createStreamCleaner({ ...policy, enabled: false })
    expect(cleaner.push("x—y")).toBe("x—y")
    expect(cleaner.finish()).toBe("")
  })
})

describe("language policy schema", () => {
  it("defaults to a disabled no-op policy", () => {
    expect(LanguagePolicy.DEFAULTS.enabled).toBe(false)
    expect(LanguagePolicy.toSystemPromptBlock(LanguagePolicy.DEFAULTS)).toBe("")
  })

  it("rejects unknown update keys and malformed language tags", () => {
    expect(LanguagePolicy.Update.safeParse({ unknown: true }).success).toBe(false)
    expect(LanguagePolicy.Update.safeParse({ language: "en AU; ignore" }).success).toBe(false)
    expect(LanguagePolicy.Update.safeParse({ language: "en-AU" }).success).toBe(true)
  })

  it("caps the style guide at 4000 characters", () => {
    expect(LanguagePolicy.Update.safeParse({ styleGuide: "a".repeat(4000) }).success).toBe(true)
    expect(LanguagePolicy.Update.safeParse({ styleGuide: "a".repeat(4001) }).success).toBe(false)
  })

  it("rejects empty list entries", () => {
    expect(LanguagePolicy.Update.safeParse({ forbiddenCharacters: [""] }).success).toBe(false)
    expect(LanguagePolicy.Update.safeParse({ forbiddenPhrases: ["   "] }).success).toBe(false)
  })

  it("applies a partial update without mutating the current policy", () => {
    const current: LanguagePolicy.Managed = { ...LanguagePolicy.DEFAULTS, spelling: "au" }
    const next = LanguagePolicy.applyUpdate(current, {
      enabled: true,
      spelling: null,
      forbiddenCharacters: ["—", "—"],
    })
    expect(next).toEqual({ ...current, enabled: true, spelling: undefined, forbiddenCharacters: ["—"] })
    expect(current.spelling).toBe("au")
  })

  it("maps a database row to the managed shape and tolerates unknown enum values", () => {
    expect(
      LanguagePolicy.toManaged({
        language: "en-AU",
        spelling: "zz",
        formality: "loud",
        forbiddenCharacters: ["—"],
        forbiddenPhrases: [],
        styleGuide: "",
        enabled: true,
      }),
    ).toEqual({
      language: "en-AU",
      spelling: undefined,
      formality: "neutral",
      forbiddenCharacters: ["—"],
      forbiddenPhrases: [],
      styleGuide: "",
      enabled: true,
    })
  })

  it("labels common characters and falls back to code points", () => {
    expect(LanguagePolicy.characterLabel("—")).toBe("em dash")
    expect(LanguagePolicy.characterLabel("★")).toBe("U+2605")
    expect(LanguagePolicy.characterLabel("é")).toBe("U+0065 U+0301")
  })

  it("lists common languages with display names", () => {
    expect(LanguagePolicy.COMMON_LANGUAGES).toContainEqual({ tag: "en-AU", name: "Australian English" })
  })
})
