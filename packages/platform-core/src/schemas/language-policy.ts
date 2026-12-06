import z from "zod"
import { cleanLanguagePolicyText, createLanguagePolicyStreamCleaner } from "./language-policy-cleanup"

export namespace LanguagePolicy {
  export const Language = z
    .string()
    .min(2)
    .max(35)
    .regex(/^[A-Za-z]{2,8}(-[A-Za-z0-9]{1,8})*$/)
  export type Language = z.infer<typeof Language>

  export const Spelling = z.enum(["us", "uk", "au", "ca"])
  export type Spelling = z.infer<typeof Spelling>

  export const Formality = z.enum(["formal", "neutral", "casual"])
  export type Formality = z.infer<typeof Formality>

  export const MAX_STYLE_GUIDE_LENGTH = 4000
  export const MAX_LIST_ENTRIES = 100
  export const MAX_PHRASE_LENGTH = 200
  export const MAX_CHARACTER_LENGTH = 16

  export const COMMON_FORBIDDEN_CHARACTERS = ["—", "–", "…", "“", "”", "‘", "’"] as const

  export const COMMON_FORBIDDEN_PHRASES = [
    "delve",
    "delving",
    "leverage",
    "leveraging",
    "in conclusion",
    "to summarize",
    "it's worth noting",
    "it is worth noting",
    "as an AI",
    "I'd be happy to",
    "certainly!",
  ] as const

  const LANGUAGE_NAMES: Readonly<Record<string, string>> = {
    "en-US": "US English",
    "en-GB": "British English",
    "en-AU": "Australian English",
    "en-CA": "Canadian English",
    "en-NZ": "New Zealand English",
    "en-IE": "Irish English",
    "en-IN": "Indian English",
    es: "Spanish",
    "es-ES": "Spanish (Spain)",
    "es-MX": "Spanish (Mexico)",
    fr: "French",
    "fr-FR": "French (France)",
    "fr-CA": "French (Canada)",
    de: "German",
    "de-DE": "German (Germany)",
    "de-CH": "German (Switzerland)",
    it: "Italian",
    pt: "Portuguese",
    "pt-BR": "Portuguese (Brazil)",
    "pt-PT": "Portuguese (Portugal)",
    nl: "Dutch",
    ja: "Japanese",
    "ja-JP": "Japanese",
    ko: "Korean",
    "zh-CN": "Simplified Chinese",
    "zh-TW": "Traditional Chinese",
    ar: "Arabic",
    ru: "Russian",
    sv: "Swedish",
    no: "Norwegian",
    da: "Danish",
    fi: "Finnish",
    pl: "Polish",
    tr: "Turkish",
    he: "Hebrew",
    hi: "Hindi",
  }

  export const COMMON_LANGUAGES: ReadonlyArray<{ readonly tag: string; readonly name: string }> = Object.entries(
    LANGUAGE_NAMES,
  ).map(([tag, name]) => ({ tag, name }))

  const CHARACTER_LABELS: Readonly<Record<string, string>> = {
    "—": "em dash",
    "–": "en dash",
    "…": "ellipsis",
    "“": "left double quote",
    "”": "right double quote",
    "‘": "left single quote",
    "’": "right single quote or apostrophe",
  }

  const PROMPT_CHARACTER_NAMES: Readonly<Record<string, string>> = {
    "—": "em-dash",
    "–": "en-dash",
    "…": "horizontal ellipsis",
    "“": "left smart quote",
    "”": "right smart quote",
    "‘": "left smart apostrophe",
    "’": "right smart apostrophe",
  }

  const ForbiddenCharacter = z.string().min(1).max(MAX_CHARACTER_LENGTH)
  const ForbiddenPhrase = z.string().trim().min(1).max(MAX_PHRASE_LENGTH)

  export const Info = z
    .object({
      id: z.string().uuid(),
      tenantId: z.string().uuid(),
      language: Language.default("en-US"),
      spelling: Spelling.optional(),
      formality: Formality.default("neutral"),
      forbiddenCharacters: z.array(z.string().min(1)).default([]),
      forbiddenPhrases: z.array(z.string().min(1)).default([]),
      styleGuide: z.string().max(MAX_STYLE_GUIDE_LENGTH).default(""),
      enabled: z.boolean().default(true),
      createdAt: z.string().datetime(),
      updatedAt: z.string().datetime(),
    })
    .meta({ ref: "LanguagePolicy" })

  export type Info = z.infer<typeof Info>

  export const Update = z
    .object({
      language: Language.optional(),
      spelling: Spelling.nullable().optional(),
      formality: Formality.optional(),
      forbiddenCharacters: z.array(ForbiddenCharacter).max(MAX_LIST_ENTRIES).optional(),
      forbiddenPhrases: z.array(ForbiddenPhrase).max(MAX_LIST_ENTRIES).optional(),
      styleGuide: z.string().max(MAX_STYLE_GUIDE_LENGTH).optional(),
      enabled: z.boolean().optional(),
    })
    .strict()
    .meta({ ref: "LanguagePolicyUpdate" })

  export type Update = z.infer<typeof Update>

  export const Managed = z
    .object({
      language: Language,
      spelling: Spelling.optional(),
      formality: Formality,
      forbiddenCharacters: z.array(z.string()),
      forbiddenPhrases: z.array(z.string()),
      styleGuide: z.string(),
      enabled: z.boolean(),
    })
    .meta({ ref: "LanguagePolicyManaged" })

  export type Managed = z.infer<typeof Managed>

  export const DEFAULTS: Managed = {
    language: "en-US",
    formality: "neutral",
    forbiddenCharacters: [],
    forbiddenPhrases: [],
    styleGuide: "",
    enabled: false,
  }

  export function toManaged(row: {
    language: string
    spelling?: string | null
    formality: string
    forbiddenCharacters: readonly string[]
    forbiddenPhrases: readonly string[]
    styleGuide: string
    enabled: boolean
  }): Managed {
    const spelling = Spelling.safeParse(row.spelling)
    const formality = Formality.safeParse(row.formality)
    return {
      language: row.language,
      spelling: spelling.success ? spelling.data : undefined,
      formality: formality.success ? formality.data : "neutral",
      forbiddenCharacters: [...row.forbiddenCharacters],
      forbiddenPhrases: [...row.forbiddenPhrases],
      styleGuide: row.styleGuide,
      enabled: row.enabled,
    }
  }

  export function applyUpdate(current: Managed, update: Update): Managed {
    const spelling = update.spelling === undefined ? current.spelling : (update.spelling ?? undefined)
    return {
      language: update.language ?? current.language,
      spelling,
      formality: update.formality ?? current.formality,
      forbiddenCharacters: update.forbiddenCharacters
        ? uniqueEntries(update.forbiddenCharacters)
        : current.forbiddenCharacters,
      forbiddenPhrases: update.forbiddenPhrases ? uniqueEntries(update.forbiddenPhrases) : current.forbiddenPhrases,
      styleGuide: update.styleGuide ?? current.styleGuide,
      enabled: update.enabled ?? current.enabled,
    }
  }

  function ownEntry(table: Readonly<Record<string, string>>, key: string): string | undefined {
    return Object.hasOwn(table, key) ? table[key] : undefined
  }

  function uniqueEntries(values: readonly string[]): string[] {
    return [...new Set(values)]
  }

  export function toSystemPromptBlock(policy: Managed | undefined): string {
    if (!policy || !policy.enabled) return ""

    const header = ["# Language and Output Policy", ""]
    const languageLine = `- Respond in **${describeLanguage(policy.language)}** (${policy.language}). Use ${describeSpelling(policy.spelling, policy.language)} spelling and conventions throughout.`
    const charactersLine =
      policy.forbiddenCharacters.length > 0
        ? [
            `- **Do NOT use these characters in any response:** ${policy.forbiddenCharacters.map((c) => `\`${c}\` (${describeCharacter(c)})`).join(", ")}. If you need a substitute, use a regular hyphen \`-\`, three dots \`...\`, or straight quotes \`"\` / \`'\`.`,
          ]
        : []
    const phrasesLine =
      policy.forbiddenPhrases.length > 0
        ? [
            `- **Do NOT use these words or phrases:** ${policy.forbiddenPhrases.map((p) => `"${p}"`).join(", ")}. Rewrite naturally without them — do not just substitute synonyms that mean the same thing.`,
          ]
        : []
    const styleGuide = policy.styleGuide.trim()
    const styleLines = styleGuide.length > 0 ? ["", "## Additional style guidance", "", styleGuide] : []
    const footer = [
      "",
      "These rules apply to **every** natural-language response, including code comments, commit messages, PR descriptions, error explanations, and inline conversational text.",
    ]

    return [
      ...header,
      languageLine,
      describeFormality(policy.formality),
      ...charactersLine,
      ...phrasesLine,
      ...styleLines,
      ...footer,
    ].join("\n")
  }

  export function describeLanguage(tag: string): string {
    return ownEntry(LANGUAGE_NAMES, tag) ?? tag
  }

  export function characterLabel(c: string): string {
    const known = ownEntry(CHARACTER_LABELS, c)
    if (known) return known
    return [...c]
      .map((point) => `U+${(point.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, "0")}`)
      .join(" ")
  }

  function describeCharacter(c: string): string {
    return (
      ownEntry(PROMPT_CHARACTER_NAMES, c) ?? `U+${c.codePointAt(0)?.toString(16).toUpperCase().padStart(4, "0") ?? "?"}`
    )
  }

  function describeFormality(formality: Formality): string {
    if (formality === "formal") return "- Tone: **formal**. Avoid contractions, slang, and casual filler."
    if (formality === "casual") return "- Tone: **casual**. Plain language, contractions are fine."
    return "- Tone: **neutral and professional**. Direct, no filler, no overformality."
  }

  const SPELLING_NAMES: Readonly<Record<Spelling, string>> = {
    us: "US",
    uk: "British",
    au: "Australian",
    ca: "Canadian",
  }

  const ENGLISH_REGION_SPELLING: Readonly<Record<string, string>> = {
    us: "US",
    gb: "British",
    au: "Australian",
    ca: "Canadian",
    nz: "New Zealand",
    ie: "Irish",
    in: "Indian",
  }

  export function describeSpelling(spelling: Spelling | undefined, language: string): string {
    if (spelling) return SPELLING_NAMES[spelling]
    if (language.startsWith("en-")) {
      const region = ownEntry(ENGLISH_REGION_SPELLING, language.slice(3).toLowerCase())
      if (region) return region
    }
    return "the locale's standard"
  }

  export const cleanText = cleanLanguagePolicyText
  export const createStreamCleaner = createLanguagePolicyStreamCleaner
}
