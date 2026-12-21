import { createEffect, createMemo, createResource, createSignal, on } from "solid-js"
import { createList } from "solid-list"
import {
  chordArrow,
  hasCommandModifier,
  isSubmitKey,
  type ListSection,
  type ListShaping,
  matchItems,
  toSections,
} from "./list-model"

type Loaded<T> = T[] | Promise<T[]>
export type ListSource<T> = T[] | ((query: string) => Loaded<T>)

export type SearchableListOptions<T> = ListShaping<T> & {
  items: ListSource<T>
  keyOf(item: T): string
  matchOn?: string[] | false
  selected?: T
  startBlank?: boolean
  onChoose?(item: T | undefined, index: number): void
}

const resolveSource = <T>(source: ListSource<T>, query: string): Loaded<T> =>
  typeof source === "function" ? source(query) : source

export function createSearchableList<T>(options: SearchableListOptions<T>) {
  const [query, setQuery] = createSignal("")
  const blank: ListSection<T>[] = []

  const [sections, { refetch }] = createResource(
    () => ({ query: query(), loaded: resolveSource(options.items, query()) }),
    async (request) => toSections(matchItems((await request.loaded) ?? [], request.query, options.matchOn), options),
    { initialValue: blank },
  )

  const entries = createMemo(() => (sections.latest ?? blank).flatMap((section) => section.entries))
  const keys = () => entries().map((entry) => options.keyOf(entry))
  const firstKey = () => keys()[0] ?? ""
  const startKey = () => {
    if (options.startBlank) return ""
    return options.selected === undefined ? firstKey() : options.keyOf(options.selected)
  }

  const cursor = createList({ items: keys, initialActive: startKey(), loop: true })

  const rewind = () => {
    if (options.startBlank) cursor.setActive("")
    else if (entries().length > 0) cursor.setActive(firstKey())
  }

  createEffect(on(sections, rewind))

  const chooseHighlighted = () => {
    const index = keys().findIndex((key) => key === cursor.active())
    if (index >= 0) options.onChoose?.(entries()[index], index)
  }

  const handleKey = (event: KeyboardEvent) => {
    const arrow = chordArrow(event)
    const submit = isSubmitKey(event)
    if (submit || arrow) event.preventDefault()
    if (submit) return chooseHighlighted()
    if (arrow) return cursor.onKeyDown(new KeyboardEvent("keydown", { key: arrow, bubbles: true }))
    if (!hasCommandModifier(event)) cursor.onKeyDown(event)
  }

  return {
    sections,
    entries,
    query,
    setQuery,
    clearQuery: () => setQuery(""),
    reload: refetch,
    rewind,
    handleKey,
    highlighted: cursor.active,
    highlight: cursor.setActive,
  }
}

export type SearchableList<T> = ReturnType<typeof createSearchableList<T>>
