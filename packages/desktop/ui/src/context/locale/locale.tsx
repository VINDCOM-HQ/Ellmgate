import * as i18n from "@solid-primitives/i18n"
import { createEffect, createMemo } from "solid-js"
import { createStore } from "solid-js/store"
import { defineScopedContext } from "@ellmgate-ai/ui/providers/scoped-context"
import { StoreScope, createStoredState } from "@/utils/stored-state"
import { dict as en, sessionWorkspace } from "@/i18n/en"
import { dict as zhHans } from "@/i18n/zh-Hans"
import { dict as zhHant } from "@/i18n/zh-Hant"
import { dict as ko } from "@/i18n/ko"
import { dict as de } from "@/i18n/de"
import { dict as es } from "@/i18n/es"
import { dict as fr } from "@/i18n/fr"
import { dict as da } from "@/i18n/da"
import { dict as ja } from "@/i18n/ja"
import { dict as pl } from "@/i18n/pl"
import { dict as ru } from "@/i18n/ru"
import { dict as ar } from "@/i18n/ar"
import { dict as nb } from "@/i18n/nb"
import { dict as ptBr } from "@/i18n/pt-BR"
import { dict as th } from "@/i18n/th"
import { dict as bs } from "@/i18n/bs"
import { strings as uiEn } from "@ellmgate-ai/ui/locales/en"
import { strings as uiZhHans } from "@ellmgate-ai/ui/locales/zh-Hans"
import { strings as uiZhHant } from "@ellmgate-ai/ui/locales/zh-Hant"
import { strings as uiKo } from "@ellmgate-ai/ui/locales/ko"
import { strings as uiDe } from "@ellmgate-ai/ui/locales/de"
import { strings as uiEs } from "@ellmgate-ai/ui/locales/es"
import { strings as uiFr } from "@ellmgate-ai/ui/locales/fr"
import { strings as uiDa } from "@ellmgate-ai/ui/locales/da"
import { strings as uiJa } from "@ellmgate-ai/ui/locales/ja"
import { strings as uiPl } from "@ellmgate-ai/ui/locales/pl"
import { strings as uiRu } from "@ellmgate-ai/ui/locales/ru"
import { strings as uiAr } from "@ellmgate-ai/ui/locales/ar"
import { strings as uiNb } from "@ellmgate-ai/ui/locales/nb"
import { strings as uiPtBr } from "@ellmgate-ai/ui/locales/pt-BR"
import { strings as uiTh } from "@ellmgate-ai/ui/locales/th"
import { strings as uiBs } from "@ellmgate-ai/ui/locales/bs"
import { browserLocale, isLocale, LOCALES, type Locale } from "./locales"

export type { Locale } from "./locales"

type Dictionary = i18n.Flatten<typeof en & typeof uiEn & typeof sessionWorkspace>
export type TranslationKey = keyof Dictionary

type Pack = readonly [Record<keyof typeof en, string>, Record<keyof typeof uiEn, string>]

const OVERLAYS = {
  "zh-Hans": [zhHans, uiZhHans],
  "zh-Hant": [zhHant, uiZhHant],
  ko: [ko, uiKo],
  de: [de, uiDe],
  es: [es, uiEs],
  fr: [fr, uiFr],
  da: [da, uiDa],
  ja: [ja, uiJa],
  pl: [pl, uiPl],
  ru: [ru, uiRu],
  ar: [ar, uiAr],
  nb: [nb, uiNb],
  "pt-BR": [ptBr, uiPtBr],
  th: [th, uiTh],
  bs: [bs, uiBs],
} satisfies Record<Exclude<Locale, "en">, Pack>

const ENGLISH: Dictionary = i18n.flatten({ ...en, ...uiEn, ...sessionWorkspace })

function dictionaryFor(locale: Locale): Dictionary {
  if (locale === "en") return ENGLISH
  const [app, ui] = OVERLAYS[locale]
  return { ...ENGLISH, ...i18n.flatten({ ...app, ...ui }) }
}

function createLocale() {
  const [store, setStore, , ready] = createStoredState(
    StoreScope.app("language"),
    createStore({ locale: browserLocale() }),
  )

  const locale = createMemo<Locale>(() => (isLocale(store.locale) ? store.locale : "en"))

  createEffect(() => {
    const active = locale()
    if (store.locale !== active) setStore("locale", active)
  })

  createEffect(() => {
    if (typeof document === "object") document.documentElement.lang = locale()
  })

  const dictionary = createMemo(() => dictionaryFor(locale()))
  const t = i18n.translator(dictionary, i18n.resolveTemplate)
  const label = (value: Locale) => t(`languages.${value}.name` as const)

  return {
    ready,
    locale,
    locales: LOCALES,
    label,
    t,
    setLocale(next: Locale) {
      setStore("locale", next)
      globalThis.dispatchEvent(new CustomEvent("ellmgate:language-changed", { detail: { locale: next } }))
    },
  }
}

export const { use: useLocale, Provider: LocaleProvider } = defineScopedContext({
  label: "Locale",
  build: createLocale,
})
