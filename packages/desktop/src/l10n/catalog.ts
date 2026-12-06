import { dict as appAr } from "../../ui/src/i18n/ar"
import { dict as appPtBr } from "../../ui/src/i18n/pt-BR"
import { dict as appBs } from "../../ui/src/i18n/bs"
import { dict as appDa } from "../../ui/src/i18n/da"
import { dict as appDe } from "../../ui/src/i18n/de"
import { dict as appEn } from "../../ui/src/i18n/en"
import { dict as appEs } from "../../ui/src/i18n/es"
import { dict as appFr } from "../../ui/src/i18n/fr"
import { dict as appJa } from "../../ui/src/i18n/ja"
import { dict as appKo } from "../../ui/src/i18n/ko"
import { dict as appNb } from "../../ui/src/i18n/nb"
import { dict as appPl } from "../../ui/src/i18n/pl"
import { dict as appRu } from "../../ui/src/i18n/ru"
import { dict as appZhHans } from "../../ui/src/i18n/zh-Hans"
import { dict as appZhHant } from "../../ui/src/i18n/zh-Hant"
import type { Locale } from "./locales"
import { messages as ar } from "./messages/ar"
import { messages as ptBr } from "./messages/pt-BR"
import { messages as bs } from "./messages/bs"
import { messages as da } from "./messages/da"
import { messages as de } from "./messages/de"
import { messages as en } from "./messages/en"
import { messages as es } from "./messages/es"
import { messages as fr } from "./messages/fr"
import { messages as ja } from "./messages/ja"
import { messages as ko } from "./messages/ko"
import { messages as nb } from "./messages/nb"
import { messages as pl } from "./messages/pl"
import { messages as ru } from "./messages/ru"
import { messages as zhHans } from "./messages/zh-Hans"
import { messages as zhHant } from "./messages/zh-Hant"

export type Catalog = typeof appEn & typeof en

type Overlay = Readonly<Record<string, string>>

const ENGLISH: Catalog = { ...appEn, ...en }

const OVERLAYS: Readonly<Record<Locale, readonly Overlay[]>> = {
  en: [],
  ar: [appAr, ar],
  "pt-BR": [appPtBr, ptBr],
  bs: [appBs, bs],
  da: [appDa, da],
  de: [appDe, de],
  es: [appEs, es],
  fr: [appFr, fr],
  ja: [appJa, ja],
  ko: [appKo, ko],
  nb: [appNb, nb],
  pl: [appPl, pl],
  ru: [appRu, ru],
  "zh-Hans": [appZhHans, zhHans],
  "zh-Hant": [appZhHant, zhHant],
}

export function catalogFor(locale: Locale): Catalog {
  return OVERLAYS[locale].reduce<Catalog>((merged, overlay) => ({ ...merged, ...overlay }), ENGLISH)
}
