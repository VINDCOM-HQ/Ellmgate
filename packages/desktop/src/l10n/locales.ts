export const SUPPORTED_LOCALES = [
  "en",
  "ar",
  "pt-BR",
  "bs",
  "da",
  "de",
  "es",
  "fr",
  "ja",
  "ko",
  "nb",
  "pl",
  "ru",
  "zh-Hans",
  "zh-Hant",
] as const

export type Locale = (typeof SUPPORTED_LOCALES)[number]

const TAG_PREFIXES: ReadonlyArray<readonly [prefix: string, locale: Locale]> = [
  ["ko", "ko"],
  ["de", "de"],
  ["es", "es"],
  ["fr", "fr"],
  ["da", "da"],
  ["ja", "ja"],
  ["pl", "pl"],
  ["ru", "ru"],
  ["ar", "ar"],
  ["no", "nb"],
  ["nb", "nb"],
  ["nn", "nb"],
  ["pt", "pt-BR"],
  ["bs", "bs"],
]

export function isLocale(value: unknown): value is Locale {
  return typeof value === "string" && SUPPORTED_LOCALES.some((locale) => locale === value)
}

export function localeForTag(tag: string): Locale | undefined {
  const lower = tag.toLowerCase()
  if (lower.startsWith("zh")) return lower.includes("hant") || /^zh-(tw|hk|mo)\b/.test(lower) ? "zh-Hant" : "zh-Hans"
  return TAG_PREFIXES.find(([prefix]) => lower.startsWith(prefix))?.[1]
}

export function localeForTags(tags: readonly string[]): Locale {
  for (const tag of tags) {
    const match = tag ? localeForTag(tag) : undefined
    if (match) return match
  }
  return "en"
}

export function systemLocale(): Locale {
  if (typeof navigator !== "object") return "en"
  return localeForTags(navigator.languages?.length ? navigator.languages : [navigator.language])
}

export function storedLocale(value: unknown): Locale | undefined {
  if (isLocale(value)) return value
  if (!value || typeof value !== "object" || Array.isArray(value) || !("locale" in value)) return undefined
  return isLocale(value.locale) ? value.locale : undefined
}
