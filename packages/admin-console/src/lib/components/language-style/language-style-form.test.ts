import { describe, expect, it } from "bun:test"
import { LanguagePolicy } from "@vindcom/platform-core/schemas/language-policy"
import {
  CHARACTER_CHIPS,
  INITIAL_FORM,
  PHRASE_CHIPS,
  addCustomCharacter,
  addCustomPhrase,
  buildLanguagePolicyUpdate,
  cleanupExample,
  formFromPolicy,
  isFormValid,
  policyFromForm,
  promptPreview,
  removeEntry,
  styleGuideCounter,
  toggleEntry,
  validateLanguageTag,
  type LanguageStyleForm,
} from "./language-style-form"

const form: LanguageStyleForm = {
  ...INITIAL_FORM,
  enabled: true,
  language: "en-AU",
  spelling: "follow",
  forbiddenCharacters: ["—", "’"],
  forbiddenPhrases: ["delve"],
}

describe("language and style form", () => {
  it("starts from the disabled defaults", () => {
    expect(INITIAL_FORM).toEqual({ ...formFromPolicy(LanguagePolicy.DEFAULTS), spelling: "follow" })
    expect(INITIAL_FORM.enabled).toBe(false)
  })

  it("names each common character chip", () => {
    expect(CHARACTER_CHIPS[0]).toEqual({ character: "—", label: "em dash" })
    expect(CHARACTER_CHIPS.map((chip) => chip.character)).toEqual([...LanguagePolicy.COMMON_FORBIDDEN_CHARACTERS])
    expect(PHRASE_CHIPS).toContain("delve")
  })

  it("builds an update that Zod accepts and clears spelling when following the language", () => {
    const update = buildLanguagePolicyUpdate({ ...form, language: " en-AU " })
    expect(update.spelling).toBeNull()
    expect(update.language).toBe("en-AU")
    expect(LanguagePolicy.Update.safeParse(update).success).toBe(true)
  })

  it("round trips a policy through the form", () => {
    const policy: LanguagePolicy.Managed = { ...LanguagePolicy.DEFAULTS, spelling: "uk", enabled: true }
    expect(policyFromForm(formFromPolicy(policy))).toEqual(policy)
  })

  it("toggles and removes entries without mutating the original list", () => {
    const original = ["—"]
    expect(toggleEntry(original, "…")).toEqual(["—", "…"])
    expect(toggleEntry(original, "—")).toEqual([])
    expect(removeEntry(original, "—")).toEqual([])
    expect(original).toEqual(["—"])
  })

  it("validates custom characters", () => {
    expect(addCustomCharacter([], "★")).toEqual({ entries: ["★"], error: null })
    expect(addCustomCharacter(["★"], "★")).toEqual({ entries: ["★"], error: null })
    expect(addCustomCharacter([], "   ").error).not.toBeNull()
    expect(addCustomCharacter([], "`").error).not.toBeNull()
    expect(addCustomCharacter([], "x".repeat(17)).error).not.toBeNull()
    const full = Array.from({ length: 100 }, (_, i) => String.fromCodePoint(0x2600 + i))
    expect(addCustomCharacter(full, "\u{1F600}").error).not.toBeNull()
  })

  it("validates custom phrases", () => {
    expect(addCustomPhrase([], "  game changer ")).toEqual({ entries: ["game changer"], error: null })
    expect(addCustomPhrase([], " ").error).not.toBeNull()
    expect(addCustomPhrase([], "a".repeat(201)).error).not.toBeNull()
  })

  it("validates language tags", () => {
    expect(validateLanguageTag("en-AU")).toBeNull()
    expect(validateLanguageTag("zh-Hant-TW")).toBeNull()
    expect(validateLanguageTag("")).not.toBeNull()
    expect(validateLanguageTag("English please")).not.toBeNull()
  })

  it("counts style guide characters against the 4000 limit", () => {
    expect(styleGuideCounter("abc")).toEqual({ label: "3 / 4000", over: false })
    expect(styleGuideCounter("a".repeat(4001)).over).toBe(true)
    expect(isFormValid({ ...form, styleGuide: "a".repeat(4001) })).toBe(false)
    expect(isFormValid({ ...form, language: "bad tag" })).toBe(false)
    expect(isFormValid(form)).toBe(true)
  })

  it("previews the exact block the gateway sends, even while the policy is switched off", () => {
    const preview = promptPreview({ ...form, enabled: false })
    expect(preview).toBe(LanguagePolicy.toSystemPromptBlock({ ...policyFromForm(form), enabled: true }))
    expect(preview).toContain("Australian English")
  })

  it("shows a before and after clean-up example that leaves code alone", () => {
    const example = cleanupExample({ ...form, forbiddenCharacters: [...form.forbiddenCharacters, "★"] })
    expect(example.before).toContain("★")
    expect(example.after).toContain("Here's the plan - it's")
    expect(example.after).not.toContain("★")
    expect(example.after).toContain('echo "code — stays as written"')
  })
})
