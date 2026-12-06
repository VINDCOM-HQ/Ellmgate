export const LOCALE_CODES = [
  "en",
  "zh-Hans",
  "zh-Hant",
  "ko",
  "de",
  "es",
  "fr",
  "da",
  "ja",
  "pl",
  "ru",
  "ar",
  "nb",
  "pt-BR",
  "th",
  "bs",
] as const

export type Locale = (typeof LOCALE_CODES)[number]

export const LOCALES: readonly Locale[] = [
  "en",
  "zh-Hans",
  "zh-Hant",
  "ko",
  "de",
  "es",
  "fr",
  "da",
  "ja",
  "pl",
  "ru",
  "bs",
  "ar",
  "nb",
  "pt-BR",
  "th",
]

const TAG_PREFIXES: ReadonlyArray<readonly [Locale, readonly string[]]> = [
  ["ko", ["ko"]],
  ["de", ["de"]],
  ["es", ["es"]],
  ["fr", ["fr"]],
  ["da", ["da"]],
  ["ja", ["ja"]],
  ["pl", ["pl"]],
  ["ru", ["ru"]],
  ["ar", ["ar"]],
  ["nb", ["no", "nb", "nn"]],
  ["pt-BR", ["pt"]],
  ["th", ["th"]],
  ["bs", ["bs"]],
]

export function isLocale(value: unknown): value is Locale {
  return typeof value === "string" && (LOCALE_CODES as readonly string[]).includes(value)
}

export function localeForTag(tag: string): Locale | undefined {
  const lower = tag.toLowerCase()
  if (lower.startsWith("zh")) return lower.includes("hant") || /^zh-(tw|hk|mo)\b/.test(lower) ? "zh-Hant" : "zh-Hans"
  return TAG_PREFIXES.find(([, prefixes]) => prefixes.some((prefix) => lower.startsWith(prefix)))?.[0]
}

export function pickLocale(tags: readonly (string | undefined)[]): Locale {
  for (const tag of tags) {
    const match = tag ? localeForTag(tag) : undefined
    if (match) return match
  }
  return "en"
}

export function browserLocale(): Locale {
  if (typeof navigator !== "object") return "en"
  return pickLocale(navigator.languages?.length ? navigator.languages : [navigator.language])
}
