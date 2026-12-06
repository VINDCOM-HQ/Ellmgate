import { type Accessor, createContext, type ParentProps, useContext } from "solid-js"
import { strings as english, type KitStringKey } from "../locales/en"

export type { KitStringKey }
export type KitStringParams = Record<string, string | number | boolean>
export type KitStrings = {
  locale: Accessor<string>
  t: (key: KitStringKey, params?: KitStringParams) => string
}

const SLOT = /{{\s*([^}]+?)\s*}}/g

export function fillTemplate(template: string, params?: KitStringParams): string {
  if (!params) return template
  return template.replace(SLOT, (_, name: string) => {
    const value = params[name]
    return value === undefined ? "" : String(value)
  })
}

export type KitCountNoun = "file" | "question"

const COUNT_FORMS = ["one", "few", "many", "other"] as const
type CountForm = (typeof COUNT_FORMS)[number]

const isCountForm = (value: string): value is CountForm => COUNT_FORMS.some((form) => form === value)

export function countForm(locale: string, count: number): CountForm {
  const category = new Intl.PluralRules(locale).select(count)
  return isCountForm(category) ? category : "other"
}

export function countLabel(strings: KitStrings, noun: KitCountNoun, count: number): string {
  return strings.t(`kit.count.${noun}.${countForm(strings.locale(), count)}`, { count })
}

const englishFallback: KitStrings = {
  locale: () => "en",
  t: (key, params) => fillTemplate(english[key] ?? key, params),
}

const KitStringsContext = createContext<KitStrings>(englishFallback)

export function KitStringsProvider(props: ParentProps<{ strings: KitStrings }>) {
  return <KitStringsContext.Provider value={props.strings}>{props.children}</KitStringsContext.Provider>
}

export function useKitStrings(): KitStrings {
  return useContext(KitStringsContext)
}
