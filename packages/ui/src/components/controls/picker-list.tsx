import { type Accessor, createEffect, createSignal, For, type JSX, on, Show } from "solid-js"
import { type ListShaping, type ListSection, isSubmitKey, movesSelection } from "../../primitives/list-model"
import { createSearchableList, type ListSource, type SearchableListOptions } from "../../primitives/searchable-list"
import { Icon, type IconName } from "../display/icon"
import { centreRow, EmptyNote, FooterRow, GroupHeading, type PickerFooter } from "./picker-parts"
import { PickerSearch, type PickerSearchOptions } from "./picker-search"

export type { PickerFooter, PickerSearchOptions }

type Maybe<T> = T | undefined

type PickerSource<T> = ListShaping<T> & {
  items: ListSource<T>
  keyOf(item: T): string
  matchOn?: string[] | false
  selected?: T
  noInitialHighlight?: boolean
}

type PickerEvents<T> = {
  onChoose?(item: Maybe<T>, index: number): void
  onHighlight?(item: Maybe<T>): void
  onRowKey?(event: KeyboardEvent, item: Maybe<T>): void
  onQueryChange?(text: string): void
}

type PickerLook<T> = {
  class?: string
  children(item: T): JSX.Element
  emptyText?: string
  loadingText?: string
  hoverGlyph?: IconName
  query?: string
  searchBar?: boolean | PickerSearchOptions
  wrapRow?(item: T, row: JSX.Element): JSX.Element
  dividers?: boolean
  footer?: PickerFooter
}

export type PickerHandle = {
  handleKey(event: KeyboardEvent): void
  attachViewport(element: Maybe<HTMLDivElement>): void
  setQuery(text: string): void
}

export type PickerListProps<T> = PickerSource<T> &
  PickerEvents<T> &
  PickerLook<T> & { ref?(handle: PickerHandle): void }

function listOptions<T>(props: PickerListProps<T>): SearchableListOptions<T> {
  return {
    get items() {
      return props.items
    },
    keyOf: (item) => props.keyOf(item),
    get matchOn() {
      return props.matchOn
    },
    get selected() {
      return props.selected
    },
    get startBlank() {
      return props.noInitialHighlight
    },
    get groupOf() {
      return props.groupOf
    },
    get order() {
      return props.order
    },
    get orderGroups() {
      return props.orderGroups
    },
    onChoose: (item, index) => props.onChoose?.(item, index),
  }
}

export function PickerList<T>(props: PickerListProps<T>) {
  const model = createSearchableList<T>(listOptions(props))
  const [viewport, setViewport] = createSignal<HTMLDivElement>()
  const [typed, setTyped] = createSignal("")
  const [pointerDriven, setPointerDriven] = createSignal(false)
  const searchField: { element?: HTMLInputElement | HTMLTextAreaElement } = {}

  const keyOf = (item: T) => props.keyOf(item)
  const highlighted = () => model.entries().find((item) => keyOf(item) === model.highlighted())
  const isSelected = (item: T) => item === props.selected

  const applyQuery = (text: string, imperative = false) => {
    const unchanged = model.query() === text
    setTyped(text)
    model.setQuery(text)
    props.onQueryChange?.(text)
    if (imperative && unchanged) model.reload()
    if (imperative && !unchanged) queueMicrotask(() => model.reload())
  }

  createEffect(() => {
    const external = props.query
    if (external === undefined || external === typed()) return
    setTyped(external)
    model.setQuery(external)
  })

  createEffect(on(model.query, () => viewport()?.scrollTo(0, 0), { defer: true }))

  createEffect(() => {
    const view = viewport()
    const selected = props.selected
    if (!view || selected === undefined) return
    const key = keyOf(selected)
    requestAnimationFrame(() => centreRow(view, key))
  })

  createEffect(() => {
    const view = viewport()
    const key = model.highlighted()
    const [first] = model.entries()
    if (pointerDriven() || first === undefined || !view || !key) return
    if (key === keyOf(first)) view.scrollTo(0, 0)
    else centreRow(view, key)
  })

  createEffect(() => props.onHighlight?.(highlighted()))

  const choose = (item: Maybe<T>, index: number) => props.onChoose?.(item, index)

  const handleKey = (event: KeyboardEvent) => {
    setPointerDriven(false)
    if (event.key === "Escape") return
    const item = highlighted()
    props.onRowKey?.(event, item)
    if (event.defaultPrevented) return
    if (isSubmitKey(event)) {
      event.preventDefault()
      if (item !== undefined) choose(item, model.entries().indexOf(item))
      return
    }
    if (!props.searchBar || movesSelection(event)) model.handleKey(event)
  }

  props.ref?.({
    handleKey,
    attachViewport: setViewport,
    setQuery: (text) => applyQuery(text, true),
  })

  const trackPointer = (item: T) => (event: MouseEvent) => {
    if (event.movementX === 0 && event.movementY === 0) return
    setPointerDriven(true)
    model.highlight(keyOf(item))
  }

  const rowView = (item: T, index: Accessor<number>, divided: Accessor<boolean>) => {
    const button = (
      <button
        type="button"
        data-slot="picker-row"
        data-key={keyOf(item)}
        data-active={keyOf(item) === model.highlighted()}
        data-selected={isSelected(item)}
        onClick={() => choose(item, index())}
        onKeyDown={handleKey}
        onMouseMove={trackPointer(item)}
        onMouseLeave={() => pointerDriven() && model.highlight(null)}
      >
        {props.children(item)}
        <Show when={isSelected(item)}>
          <span data-slot="picker-row-check">
            <Icon name="check-small" />
          </span>
        </Show>
        <Show when={props.hoverGlyph}>
          {(name) => (
            <span data-slot="picker-row-active">
              <Icon name={name()} />
            </span>
          )}
        </Show>
        <Show when={props.dividers && divided()}>
          <span data-slot="picker-row-divider" />
        </Show>
      </button>
    )
    return props.wrapRow ? props.wrapRow(item, button) : button
  }

  const groupView = (group: ListSection<T>, last: Accessor<boolean>) => {
    const divided = (index: number) => index < group.entries.length - 1 || (Boolean(props.footer) && last())
    return (
      <div data-slot="picker-group">
        <Show when={group.heading}>{(heading) => <GroupHeading category={heading()} viewport={viewport} />}</Show>
        <div data-slot="picker-rows">
          <For each={group.entries}>{(item, index) => rowView(item, index, () => divided(index()))}</For>
          <Show when={last()}>
            <FooterRow footer={props.footer} />
          </Show>
        </div>
      </div>
    )
  }

  const groups = () => model.sections.latest
  const isLast = (position: Accessor<number>) => () => position() === groups().length - 1

  return (
    <div data-component="picker" classList={{ [props.class ?? ""]: Boolean(props.class) }}>
      <Show when={props.searchBar}>
        <PickerSearch
          options={typeof props.searchBar === "object" ? props.searchBar : {}}
          value={typed()}
          onChange={(text) => applyQuery(text)}
          onKeyDown={handleKey}
          inputRef={(element) => {
            searchField.element = element
          }}
          onClear={() => {
            applyQuery("")
            queueMicrotask(() => searchField.element?.focus())
          }}
        />
      </Show>
      <div ref={setViewport} data-slot="picker-scroll">
        <Show
          when={model.entries().length > 0 || props.footer}
          fallback={
            <EmptyNote
              loading={model.sections.loading}
              query={model.query()}
              loadingText={props.loadingText}
              emptyText={props.emptyText}
            />
          }
        >
          <For each={groups()}>{(group, position) => groupView(group, isLast(position))}</For>
          <Show when={groups().length === 0}>
            <div data-slot="picker-group">
              <div data-slot="picker-rows">
                <FooterRow footer={props.footer} />
              </div>
            </div>
          </Show>
        </Show>
      </div>
    </div>
  )
}
