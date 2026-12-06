import { LanguagePolicy } from "@vindcom/platform-core/schemas/language-policy"

export type SpellingChoice = LanguagePolicy.Spelling | "follow"

export type LanguageStyleForm = {
  readonly enabled: boolean
  readonly language: string
  readonly spelling: SpellingChoice
  readonly formality: LanguagePolicy.Formality
  readonly forbiddenCharacters: readonly string[]
  readonly forbiddenPhrases: readonly string[]
  readonly styleGuide: string
}

export type EntryResult = { readonly entries: readonly string[]; readonly error: string | null }

export const SPELLING_OPTIONS: ReadonlyArray<{ readonly value: SpellingChoice; readonly label: string }> = [
  { value: "follow", label: "Follow the language" },
  { value: "us", label: "US" },
  { value: "uk", label: "UK" },
  { value: "au", label: "Australian" },
  { value: "ca", label: "Canadian" },
]

export const FORMALITY_OPTIONS: ReadonlyArray<{
  readonly value: LanguagePolicy.Formality
  readonly label: string
  readonly help: string
}> = [
  { value: "formal", label: "Formal", help: "No contractions, slang or casual filler." },
  { value: "neutral", label: "Neutral", help: "Direct and professional." },
  { value: "casual", label: "Casual", help: "Plain language, contractions are fine." },
]

export const CHARACTER_CHIPS: ReadonlyArray<{ readonly character: string; readonly label: string }> =
  LanguagePolicy.COMMON_FORBIDDEN_CHARACTERS.map((character) => ({
    character,
    label: LanguagePolicy.characterLabel(character),
  }))

export const PHRASE_CHIPS: readonly string[] = [...LanguagePolicy.COMMON_FORBIDDEN_PHRASES]

export const INITIAL_FORM: LanguageStyleForm = formFromPolicy(LanguagePolicy.DEFAULTS)

export function formFromPolicy(policy: LanguagePolicy.Managed): LanguageStyleForm {
  return {
    enabled: policy.enabled,
    language: policy.language,
    spelling: policy.spelling ?? "follow",
    formality: policy.formality,
    forbiddenCharacters: [...policy.forbiddenCharacters],
    forbiddenPhrases: [...policy.forbiddenPhrases],
    styleGuide: policy.styleGuide,
  }
}

export function policyFromForm(form: LanguageStyleForm): LanguagePolicy.Managed {
  return {
    language: form.language.trim(),
    spelling: form.spelling === "follow" ? undefined : form.spelling,
    formality: form.formality,
    forbiddenCharacters: [...form.forbiddenCharacters],
    forbiddenPhrases: [...form.forbiddenPhrases],
    styleGuide: form.styleGuide,
    enabled: form.enabled,
  }
}

export function buildLanguagePolicyUpdate(form: LanguageStyleForm): LanguagePolicy.Update {
  return {
    enabled: form.enabled,
    language: form.language.trim(),
    spelling: form.spelling === "follow" ? null : form.spelling,
    formality: form.formality,
    forbiddenCharacters: [...form.forbiddenCharacters],
    forbiddenPhrases: [...form.forbiddenPhrases],
    styleGuide: form.styleGuide,
  }
}

export function validateLanguageTag(raw: string): string | null {
  const tag = raw.trim()
  if (tag.length === 0) return "Enter a language tag, for example en-AU."
  return LanguagePolicy.Language.safeParse(tag).success
    ? null
    : "Use a BCP 47 language tag, for example en-AU or fr-CA."
}

export function toggleEntry(entries: readonly string[], value: string): readonly string[] {
  return entries.includes(value) ? entries.filter((entry) => entry !== value) : [...entries, value]
}

export function removeEntry(entries: readonly string[], value: string): readonly string[] {
  return entries.filter((entry) => entry !== value)
}

function withLimit(entries: readonly string[], value: string): EntryResult {
  if (entries.includes(value)) return { entries, error: null }
  if (entries.length >= LanguagePolicy.MAX_LIST_ENTRIES) {
    return { entries, error: `You can list up to ${LanguagePolicy.MAX_LIST_ENTRIES} entries.` }
  }
  return { entries: [...entries, value], error: null }
}

export function addCustomCharacter(entries: readonly string[], raw: string): EntryResult {
  if (raw.length === 0 || raw.trim().length === 0) return { entries, error: "Enter a character to forbid." }
  if (raw.includes("`")) return { entries, error: "The backtick marks code, so it cannot be forbidden." }
  if (raw.length > LanguagePolicy.MAX_CHARACTER_LENGTH) {
    return { entries, error: "Enter one character at a time." }
  }
  return withLimit(entries, raw.trim())
}

export function addCustomPhrase(entries: readonly string[], raw: string): EntryResult {
  const phrase = raw.trim()
  if (phrase.length === 0) return { entries, error: "Enter a word or phrase to forbid." }
  if (phrase.length > LanguagePolicy.MAX_PHRASE_LENGTH) {
    return { entries, error: `Keep each phrase under ${LanguagePolicy.MAX_PHRASE_LENGTH} characters.` }
  }
  return withLimit(entries, phrase)
}

export function isCleanedAutomatically(character: string): boolean {
  return [...character].length === 1
}

export function styleGuideCounter(text: string): { readonly label: string; readonly over: boolean } {
  return {
    label: `${text.length} / ${LanguagePolicy.MAX_STYLE_GUIDE_LENGTH}`,
    over: text.length > LanguagePolicy.MAX_STYLE_GUIDE_LENGTH,
  }
}

export function promptPreview(form: LanguageStyleForm): string {
  return LanguagePolicy.toSystemPromptBlock(policyFromForm({ ...form, enabled: true }))
}

const SAMPLE_PROSE = "Here’s the plan — it’s “simple”… Steps 1–3 are done."
const SAMPLE_CODE = '```sh\necho "code — stays as written"\n```'

export function cleanupExample(form: LanguageStyleForm): { readonly before: string; readonly after: string } {
  const common = new Set<string>(LanguagePolicy.COMMON_FORBIDDEN_CHARACTERS)
  const custom = form.forbiddenCharacters.filter((c) => !common.has(c) && isCleanedAutomatically(c))
  const customLine = custom.length > 0 ? ` Rated ${custom.join("")} today.` : ""
  const before = `${SAMPLE_PROSE}${customLine}\n\n${SAMPLE_CODE}`
  const after = LanguagePolicy.cleanText(policyFromForm({ ...form, enabled: true }), before)
  return { before, after }
}

export function isFormValid(form: LanguageStyleForm): boolean {
  return validateLanguageTag(form.language) === null && !styleGuideCounter(form.styleGuide).over
}
