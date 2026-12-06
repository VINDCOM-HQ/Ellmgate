import { resolveTemplate, translator } from "@solid-primitives/i18n"
import { Store } from "@tauri-apps/plugin-store"
import { catalogFor, type Catalog } from "./catalog"
import { storedLocale, systemLocale, type Locale } from "./locales"

const SETTINGS_FILE = "ellmgate.global.dat"
const LANGUAGE_KEY = "language"

type Active = { readonly locale: Locale; readonly catalog: Catalog }

const activate = (locale: Locale): Active => ({ locale, catalog: catalogFor(locale) })

let active = activate(systemLocale())
let savedLocale: Promise<Locale> | undefined

const lookup = translator(() => active.catalog, resolveTemplate)

export function t(key: keyof Catalog, params?: Record<string, string | number>) {
  return lookup(key, params)
}

export function applyLocale(value: unknown): Locale {
  active = activate(storedLocale(value) ?? active.locale)
  return active.locale
}

async function readSavedLanguage(): Promise<unknown> {
  const store = await Store.load(SETTINGS_FILE).catch(() => null)
  if (!store) return undefined
  const raw = await store.get(LANGUAGE_KEY).catch(() => null)
  return typeof raw === "string" ? JSON.parse(raw) : raw
}

export function loadSavedLocale(): Promise<Locale> {
  savedLocale ??= readSavedLanguage()
    .then(applyLocale)
    .catch(() => active.locale)
  return savedLocale
}
